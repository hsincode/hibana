import { useContext, useEffect, useState } from "react";
import {
  Link,
  NavLink,
  Navigate,
  useLocation,
  useParams,
} from "react-router-dom";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  api,
  apiCached,
  type Catalog,
  type GuildSettings,
  type GuildSummary,
  type Me,
} from "./api";
import { AgentSections, guildEffective } from "./Agent";
import { GuildArtifacts } from "./Artifacts";
import { GuildData } from "./Data";
import { GuildSchedules } from "./Schedules";
import { GuildSwitcher } from "./GuildSwitcher";
import { Select } from "./controls";
import { roleAllows } from "./ModelPicker";
import {
  DEFAULT_TEXT_MODEL,
  TEXT_MODEL_EFFORTS,
  isTextModelPreset,
} from "@hibana/shared/settings";
import { GUILD_PAGES, LEGACY_SECTION_PAGE, guildPath } from "./nav";
import {
  Row,
  RowMark,
  SaveMarksContext,
  useReportSave,
  useRowTarget,
} from "./save";
import { ContextSection, useOptimisticPatch, type PatchFn } from "./settings";
import { ReloadGuildsContext } from "./Shell";
import { SkillManager } from "./Skills";
import { FALLBACK_TRIGGERS, TriggerEditor } from "./Triggers";
import {
  Alert,
  Avatar,
  Badge,
  BoolSeg,
  Effective,
  Empty,
  Icon,
  ManageNote,
  Modal,
  Notice,
  Section,
  Skeleton,
  ToastArea,
  cdnUrl,
  useDocumentTitle,
  useHashScroll,
  useToasts,
} from "./ui";

/* ============================================================
   サーバー設定
   1 つのサーバーを 7 ページに分けて見せる。設定の読み込みと保存のキューは
   ここで 1 度だけ持ち、ページを行き来しても保存中の変更や書きかけの文章が残るようにする。
   ============================================================ */
export function GuildPage() {
  const { id, "*": rest = "" } = useParams<{ id: string; "*": string }>();
  const location = useLocation();
  const [cat, setCat] = useState<Catalog | null>(null);
  const [settings, setSettings] = useState<GuildSettings | null>(null);
  // 設定を変えられるか（#166）。メンバーは開けて、見るだけ。旧 API は返さない。
  const [canEdit, setCanEdit] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [guild, setGuild] = useState<GuildSummary | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  // コンテキストの書きかけ。他のページを見て戻っても残す。
  const [draft, setDraft] = useState<string | null>(null);
  const { toasts, push } = useToasts();
  const { patch, save, marks } = useOptimisticPatch<GuildSettings>({
    settings,
    setSettings,
    presets: cat?.presets ?? [],
    send: (body) => {
      if (!id) return Promise.reject(new Error("missing guild id"));
      return api<{ settings: GuildSettings; snapshot_version?: number }>(
        `/api/guilds/${id}/settings`,
        {
          method: "PATCH",
          body: JSON.stringify(body),
        },
      );
    },
    onError: (message) => push("error", message),
    scope: id,
  });

  const path = rest.replace(/\/$/, "");
  const page = GUILD_PAGES.find((p) => p.path === path);
  useDocumentTitle(
    `${guild ? `${guild.name} · ` : ""}${page?.label ?? "サーバー設定"}`,
  );
  useReportSave(page?.autosave ? save : null);

  useEffect(() => {
    // Reuse the authorized list; cancellation prevents a previous route's
    // identity from appearing when navigating directly between guilds.
    let active = true;
    setGuild(null);
    apiCached<{ guilds: GuildSummary[] }>("/api/guilds")
      .then(({ guilds }) => {
        if (!active) return;
        setGuilds(guilds);
        setGuild(guilds.find((g) => g.id === id) ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    setErr(null);
    setSettings(null);
    setCanEdit(false);
    setDraft(null);
    apiCached<Catalog>("/api/catalog")
      .then((c) => {
        if (active) setCat(c);
      })
      .catch((e) => {
        if (active) setErr(String(e.message ?? e));
      });
    apiCached<Me>("/api/me")
      .then((m) => {
        if (active) setMe(m);
      })
      .catch(() => {
        if (active) setMe(null);
      });
    api<{ settings: GuildSettings; can_edit?: boolean }>(
      `/api/guilds/${id}/settings`,
    )
      .then((r) => {
        if (!active) return;
        setSettings(r.settings);
        setCanEdit(r.can_edit !== false);
      })
      .catch((e) => {
        if (active) setErr(String(e.message ?? e));
      });
    // サーバーを切り替えた直後に、前のサーバーの応答が遅れて届いても表示しない。
    return () => {
      active = false;
    };
  }, [id]);

  const ready = !!cat && !!settings;
  useHashScroll(ready && !!page);
  useRowTarget(ready && !!page);

  // サーバー単位の停止（#64）。状態は誰にでも見せ、操作は Moderator 以上にだけ出す
  // （API も、それ以外の人の変更を断る）。設定を読むまでは、一覧が返した値で出しておく。
  const stopped = settings?.bot_disabled ?? guild?.bot_disabled;
  const canStop = me?.can_moderate === true && !!settings;
  // 確認のダイアログは、開いた時点の向きを持つ。開いている間に状態が変わっても、書いてある操作だけを送る。
  const [asking, setAsking] = useState<"stop" | "resume" | null>(null);
  useEffect(() => setAsking(null), [id]);
  const reloadGuilds = useContext(ReloadGuildsContext);
  const botMark = marks.marks["g-bot"];
  useEffect(() => {
    if (botMark !== "saved") return;
    // 保存できたら、一覧を読み直して、切替・パレット・サーバー一覧の「停止中」を追いつかせる。
    reloadGuilds();
    let active = true;
    apiCached<{ guilds: GuildSummary[] }>("/api/guilds")
      .then((r) => {
        if (active) setGuilds(r.guilds);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [botMark, reloadGuilds]);

  if (!id) return <Navigate to="/" replace />;
  // 1 ページだった頃の節へのリンクは、分かれた先のページへ送る。
  const legacy =
    path === "" ? LEGACY_SECTION_PAGE[location.hash.slice(1)] : undefined;
  if (legacy)
    return <Navigate to={`${guildPath(id, legacy)}${location.hash}`} replace />;

  if (!page) {
    return (
      <div className="page">
        <Empty
          heading
          title="ページが見つからない"
          body="URL を確認してね。"
          action={
            <Link className="btn" to={guildPath(id)}>
              このサーバーの設定へ
            </Link>
          }
        />
      </div>
    );
  }

  const needsSettings = page.autosave;
  return (
    <SaveMarksContext.Provider value={marks}>
      {/* エージェントのページは、設定の右に「実際の動作」を置くので幅を広げる。 */}
      <div className={`page${page.wide || page.path === "" ? " is-wide" : ""}`}>
        <header className="page-head">
          <div className="guild-heading">
            <Avatar
              key={guild?.id ?? id}
              src={guild ? cdnUrl("icons", guild.id, guild.icon) : null}
              name={guild?.name ?? id}
              large
            />
            <div className="titles">
              <p className="eyebrow">
                Server
                {/* 設定を変えられるか（#166）。旧 API は can_manage を返さないので、そのときは書かない。 */}
                {guild?.can_manage === true && " ・ 管理できます"}
                {guild?.can_manage === false && " ・ 見るだけ"}
              </p>
              <h1>{guild?.name ?? "サーバー設定"}</h1>
              <p className="sub">
                サーバー設定 · <span className="mono">{id}</span>
              </p>
            </div>
            {stopped !== undefined && (
              <div className="guild-status">
                {/* 「有効」は設定の状態。bot のプロセスが動いているかどうかは、ここからは分からない。 */}
                <Badge tone={stopped ? "danger" : "ok"}>
                  {stopped ? "停止中" : "有効"}
                </Badge>
                {canStop && (
                  // modal にしない: メニューから確認のダイアログを開くとき、フォーカスの取り合いにならないようにする。
                  <Dropdown.Root modal={false}>
                    <Dropdown.Trigger
                      className="icon-btn bordered"
                      aria-label="サーバーの操作"
                    >
                      <Icon.more size={18} />
                    </Dropdown.Trigger>
                    <Dropdown.Portal>
                      <Dropdown.Content
                        className="pop"
                        align="end"
                        sideOffset={6}
                        collisionPadding={8}
                      >
                        <Dropdown.Item
                          className={`pop-item${stopped ? "" : " is-danger"}`}
                          onSelect={() =>
                            setAsking(stopped ? "resume" : "stop")
                          }
                        >
                          <Icon.power />
                          <span className="grow">
                            {stopped
                              ? "bot を再開する"
                              : "このサーバーで bot を止める"}
                          </span>
                        </Dropdown.Item>
                      </Dropdown.Content>
                    </Dropdown.Portal>
                  </Dropdown.Root>
                )}
                <RowMark k="g-bot" />
              </div>
            )}
            {guilds.length > 1 && (
              <GuildSwitcher
                guilds={guilds}
                currentId={id}
                name={guild?.name ?? id}
              />
            )}
          </div>
          {/* 7 ページのタブ帯。どの幅でも出す（サイドバーは無い、#204）。 */}
          <nav className="guild-tabs" aria-label="サーバーのページ">
            {GUILD_PAGES.map((p) => (
              <NavLink key={p.path} to={guildPath(id, p.path)} end>
                {p.label}
              </NavLink>
            ))}
          </nav>
          {stopped && (
            <Notice
              action={
                canStop && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setAsking("resume")}
                  >
                    再開する
                  </button>
                )
              }
            >
              このサーバーでは bot
              を止めています。設定は変えられますが、メッセージと通話に応答せず、定時アクションも動きません。
            </Notice>
          )}
        </header>

        {needsSettings && err && !ready && <Alert>{err}</Alert>}
        {needsSettings && !err && !ready && (
          <div className="skel-stack" aria-busy="true">
            <span className="sr">読み込み中…</span>
            <Skeleton height={92} />
            <Skeleton height={210} />
            <Skeleton height={210} />
          </div>
        )}

        {ready && page.path === "" && (
          // 「実際の動作」は HTML では設定より先に置く: 狭い幅では設定の上、広い幅では右の列に出る。
          <div className="cols">
            <Effective
              title="実際の動作"
              caption="保存した設定の組み合わせから決まる値です。bot の環境変数や接続の状態は反映していません。"
              items={guildEffective(settings)}
            />
            {/* 見るだけの人には、同じ部品を無効にして見せる（fieldset の disabled、#166）。 */}
            <fieldset className="app-fields" disabled={!canEdit}>
              {!canEdit && <ManageNote />}
              <AgentSections
                scope="guild"
                catalog={cat}
                settings={settings}
                role={me?.role}
                patch={patch}
              />
            </fieldset>
          </div>
        )}
        {ready && needsSettings && page.path !== "" && (
          <fieldset className="app-fields" disabled={!canEdit}>
            {!canEdit && <ManageNote />}
            {page.path === "tools" && (
              <ToolsSections
                catalog={cat}
                settings={settings}
                role={me?.role}
                patch={patch}
              />
            )}
            {page.path === "context" && (
              <ContextSection
                scope="guild"
                value={settings.context?.text ?? ""}
                personaOverride={settings.context?.persona_override ?? false}
                draft={draft}
                onDraft={setDraft}
                patch={patch}
              />
            )}
          </fieldset>
        )}
        {page.path === "skills" && (
          <Section
            title="スキル"
            desc="このサーバーで bot が使えるスキルです。作成・削除・有効の切り替えは、bot が次に同期したときに反映されます。"
          >
            <SkillManager key={id} guildId={id} guilds={guilds} />
          </Section>
        )}
        {page.path === "artifacts" && (
          <GuildArtifacts guildId={id} push={push} />
        )}
        {page.path === "schedules" && (
          <GuildSchedules key={id} guildId={id} push={push} />
        )}
        {page.path === "data" && (
          <GuildData key={id} guildId={id} push={push} />
        )}

        <Modal
          open={asking !== null}
          onClose={() => setAsking(null)}
          title={
            asking === "resume"
              ? "bot を再開する"
              : "このサーバーで bot を止める"
          }
          size="narrow"
        >
          <p>
            <strong>{guild?.name ?? id}</strong> の bot を
            {asking === "resume" ? "再開します。" : "止めます。"}
          </p>
          <p className="muted">
            {asking === "resume"
              ? "このサーバーのメッセージと通話に、また応答するようになります。定時アクションも動きます。"
              : "メッセージと通話に応答しなくなり、定時アクションも動きません。設定は消えません。"}
          </p>
          <div className="modal-foot">
            <button
              type="button"
              className="btn"
              onClick={() => setAsking(null)}
            >
              キャンセル
            </button>
            <button
              type="button"
              className={
                asking === "resume" ? "btn btn-primary" : "btn btn-danger"
              }
              onClick={() => {
                setAsking(null);
                patch({ bot_disabled: asking === "stop" }, "g-bot");
              }}
            >
              {asking === "resume" ? "再開する" : "止める"}
            </button>
          </div>
        </Modal>

        <ToastArea toasts={toasts} />
      </div>
    </SaveMarksContext.Provider>
  );
}

/** ツールと挙動: MCP・挙動・トリガー。temperature などは全体の設定（#161）。 */
function ToolsSections({
  catalog: c,
  settings: s,
  role,
  patch,
}: {
  catalog: Catalog;
  settings: GuildSettings;
  role: string | undefined;
  patch: PatchFn;
}) {
  // 録音の要約に使うモデル（#118）。Anthropic API のモデルだけ（Auto・Workspace を除く）。
  // 送るときはモデルと effort の組を丸ごと送る（片方だけの保存で、もう片方を失わない）。
  const textModel = s.text_model ?? DEFAULT_TEXT_MODEL;
  const textPresets = c.presets.filter(
    (p) =>
      isTextModelPreset(p.id) &&
      (p.published !== false || p.id === textModel.preset),
  );
  // 選んだ後に非公開になったモデルは、bot では既定で動き、もう選べない（保存も API に断られる）。
  // effort だけを変えるときは、既定のモデルと組にして保存する。カタログはスタッフにしか
  // 非公開のプリセットを返さないので、カタログに無いものも非公開として扱う。
  const keptPreset = c.presets.some(
    (p) => p.id === textModel.preset && p.published !== false,
  )
    ? textModel.preset
    : DEFAULT_TEXT_MODEL.preset;
  const bool = (
    row: string,
    name: string,
    value: boolean | null | undefined,
    onChange: (v: boolean) => void,
    // コマンド名と同じ綴りの項目は等幅で見せる。
    mono = true,
  ) => (
    <Row k={row} name={name} mono={mono} inline>
      {(nameId) => (
        <BoolSeg labelledBy={nameId} value={value} onChange={onChange} />
      )}
    </Row>
  );

  return (
    <>
      <p className="moved-note">
        temperature・exa・スレッド履歴と要約・MCP サーバー
        URL・通話の設定は、すべてのサーバーで共通の
        <Link to="/settings">全体の設定</Link>
        にあります。
      </p>

      <Section id="mcp" title="MCP">
        <div className="rows">
          {bool(
            "g-mcp-enabled",
            "外部 MCP",
            s.mcp_enabled,
            (v) => patch({ mcp_enabled: v }, "g-mcp-enabled"),
            false,
          )}
        </div>
      </Section>

      <Section id="behavior" title="サーバーツール / スレッド / 録音">
        <div className="rows">
          {bool("g-server-tools", "server-tools", s.server_tools ?? true, (v) =>
            patch({ server_tools: v }, "g-server-tools"),
          )}
          {bool("g-thread-only", "thread-only", s.thread_only ?? false, (v) =>
            patch({ thread_only: v }, "g-thread-only"),
          )}
          {bool(
            "g-url-previews",
            "URL previews",
            s.suppress_embeds == null ? null : !s.suppress_embeds,
            (v) => patch({ suppress_embeds: !v }, "g-url-previews"),
          )}
          <Row
            k="g-text-model"
            name="Text Generation Model"
            hint="録音（/recording）の要約を作るモデル。既定は Claude Haiku 5.5 / medium。"
          >
            <div className="row-pair">
              <Select
                aria-label="Text Generation Model"
                // 非公開でカタログに無いモデルは、bot と同じく既定を出す。
                value={
                  textPresets.some((p) => p.id === textModel.preset)
                    ? textModel.preset
                    : DEFAULT_TEXT_MODEL.preset
                }
                onValueChange={(preset) =>
                  patch(
                    { text_model: { ...textModel, preset } },
                    "g-text-model",
                  )
                }
              >
                {textPresets.map((p) => {
                  const hidden = p.published === false;
                  const locked = !roleAllows(role, p.min_role, c.roles);
                  return (
                    <option key={p.id} value={p.id} disabled={hidden || locked}>
                      {hidden
                        ? `${p.label}（非公開。既定で動きます）`
                        : locked
                          ? `${p.label}（${p.min_role} 以上）`
                          : p.label}
                    </option>
                  );
                })}
              </Select>
              <Select
                aria-label="Text Generation Model の effort"
                value={textModel.effort}
                onValueChange={(effort) =>
                  patch(
                    { text_model: { preset: keptPreset, effort } },
                    "g-text-model",
                  )
                }
              >
                {TEXT_MODEL_EFFORTS.map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </Select>
            </div>
          </Row>
        </div>
      </Section>

      <TriggerEditor
        builtins={c.triggers ?? FALLBACK_TRIGGERS}
        extra={s.extra_triggers ?? null}
        disabled={s.disabled_triggers ?? []}
        patch={patch}
      />
    </>
  );
}
