import { useEffect, useId, useState } from "react";
import {
  MCP_DESCRIPTION_MAX,
  MCP_NAME_MAX,
  MCP_SERVERS_MAX,
  MCP_TOKEN_MAX,
  MCP_TOKEN_MIN,
  type McpServerSummary,
  type McpServerView,
} from "@hibana/shared/mcp";
import { api, apiCached, type GuildSummary } from "./api";
import { useTrackBotSync } from "./sync";
import {
  Alert,
  Badge,
  BoolSeg,
  Icon,
  Modal,
  Section,
  Seg,
  Skeleton,
} from "./ui";

/* ============================================================
   登録した MCP サーバー
   全サーバー共通の MCP（Global.tsx の「MCP サーバー URL」）とは別に、使える
   サーバーを選んで登録する。合鍵は送るだけで、API は返さない（あるかどうかだけが
   分かる）。変えられない人には、API が名前と説明しか返さない。docs/mcp.md
   ============================================================ */

type Response =
  | { can_edit: false; servers: McpServerSummary[] }
  | {
      can_edit: true;
      servers: McpServerView[];
      /** 合鍵を保存できない理由（API に WEB_SESSION_SECRET が無い）。保存できるなら null。 */
      token_problem: string | null;
    };
type Saved = { servers: McpServerView[]; snapshot_version: number };
type Draft = {
  /** 編集中の登録。null は新規。 */
  current: McpServerView | null;
  name: string;
  description: string;
  url: string;
  enabled: boolean;
  guild_ids: string[];
  tokenMode: "keep" | "replace" | "remove";
  token: string;
};

const draftOf = (current: McpServerView | null): Draft => ({
  current,
  name: current?.name ?? "",
  description: current?.description ?? "",
  url: current?.url ?? "",
  enabled: current?.enabled ?? true,
  guild_ids: current?.guild_ids ?? [],
  tokenMode: current && current.token !== "none" ? "keep" : "replace",
  token: "",
});

const TOKEN_LABEL: Record<McpServerView["token"], string> = {
  none: "合鍵なし",
  stored: "合鍵あり",
  unreadable: "合鍵を読み出せません",
};

export function McpServersPanel() {
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<McpServerView | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const trackBotSync = useTrackBotSync();

  useEffect(() => {
    let active = true;
    api<Response>("/api/mcp-servers")
      .then((r) => active && setData(r))
      .catch((e) => active && setError(String(e.message ?? e)));
    // 名前を引くためだけに使う。取れなければ ID のまま出す。
    apiCached<{ guilds: GuildSummary[] }>("/api/guilds")
      .then((r) => active && setGuilds(r.guilds))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  /** 変更を送る。成功したら true。応答の一覧で画面を置き換える。 */
  async function send(path: string, method: string, body?: unknown) {
    setBusy(true);
    setFormError("");
    try {
      const r = await api<Saved>(`/api/mcp-servers${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      setData((d) => (d?.can_edit ? { ...d, servers: r.servers } : d));
      trackBotSync(r.snapshot_version);
      return true;
    } catch (e) {
      setFormError(String((e as Error).message ?? e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(d: Draft) {
    const token =
      d.tokenMode === "remove"
        ? { token: null }
        : d.tokenMode === "replace" && d.token.trim()
          ? { token: d.token.trim() }
          : {};
    const fields = {
      description: d.description,
      url: d.url,
      enabled: d.enabled,
      guild_ids: d.guild_ids,
      ...token,
    };
    const ok = d.current
      ? await send(`/${encodeURIComponent(d.current.name)}`, "PATCH", fields)
      : await send("", "POST", { name: d.name, ...fields });
    // 入れた合鍵を画面の状態に残さない。
    if (ok) setDraft(null);
  }
  const edit = (current: McpServerView | null) => {
    setFormError("");
    setDraft(draftOf(current));
  };
  const guildName = (id: string) => guilds.find((g) => g.id === id)?.name ?? id;

  return (
    <Section
      id="mcp-servers"
      title="登録した MCP サーバー"
      desc="上の MCP とは別に、使えるサーバーを選んで登録します。DM では使えません。「ツールと挙動」で外部 MCP を off にしたサーバーでも使えません。"
    >
      <div data-row="a-mcp-servers" className="mcp-servers">
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Skeleton height={64} />}
        {data && !data.servers.length && (
          <p className="muted">登録した MCP サーバーはありません。</p>
        )}
        {data && !data.can_edit && data.servers.length > 0 && (
          <ul className="account-list">
            {data.servers.map((s) => (
              <li key={s.name}>
                <div className="mcp-server">
                  <strong className="mono">{s.name}</strong>
                  {s.description && <p className="muted">{s.description}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {data?.can_edit && (
          <>
            {data.servers.length > 0 && (
              <ul className="account-list">
                {data.servers.map((s) => (
                  <li key={s.name} aria-label={s.name}>
                    <div className="mcp-server">
                      <span className="mcp-server-name">
                        <strong className="mono">{s.name}</strong>
                        <Badge tone={s.enabled ? "ok" : ""}>
                          {s.enabled ? "有効" : "無効"}
                        </Badge>
                        <Badge tone={s.token === "unreadable" ? "danger" : ""}>
                          {TOKEN_LABEL[s.token]}
                        </Badge>
                      </span>
                      {s.description && (
                        <p className="muted">{s.description}</p>
                      )}
                      <p className="mono mcp-server-url">{s.url}</p>
                      <p className="field-hint">
                        {s.guild_ids.length
                          ? `使えるサーバー: ${s.guild_ids.map(guildName).join("、")}`
                          : "使えるサーバーが選ばれていないため、どこでも使えません。"}
                      </p>
                    </div>
                    <span className="cell-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy}
                        onClick={() => edit(s)}
                      >
                        編集
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy}
                        onClick={() => {
                          setFormError("");
                          setRemoving(s);
                        }}
                      >
                        削除
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="toolbar">
              <button
                type="button"
                className="btn"
                disabled={busy || data.servers.length >= MCP_SERVERS_MAX}
                onClick={() => edit(null)}
              >
                MCP サーバーを登録
              </button>
              {data.servers.length >= MCP_SERVERS_MAX && (
                <span className="muted">
                  登録できるのは {MCP_SERVERS_MAX} 件までです。
                </span>
              )}
            </div>
          </>
        )}
      </div>

      <Modal
        open={draft !== null}
        onClose={() => !busy && setDraft(null)}
        title={
          draft?.current ? `${draft.current.name} を編集` : "MCP サーバーを登録"
        }
      >
        {formError && <Alert>{formError}</Alert>}
        {draft && data?.can_edit && (
          <McpServerForm
            draft={draft}
            guilds={guilds}
            tokenProblem={data.token_problem}
            busy={busy}
            onChange={setDraft}
            onSubmit={() => void save(draft)}
          />
        )}
      </Modal>
      <Modal
        open={removing !== null}
        onClose={() => !busy && setRemoving(null)}
        title="MCP サーバーを削除"
        size="narrow"
      >
        {formError && <Alert>{formError}</Alert>}
        <p>
          <span className="mono">{removing?.name}</span>{" "}
          の登録を、保存した合鍵ごと削除します。
        </p>
        <div className="modal-foot">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setRemoving(null)}
          >
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={async () => {
              if (
                removing &&
                (await send(`/${encodeURIComponent(removing.name)}`, "DELETE"))
              )
                setRemoving(null);
            }}
          >
            <Icon.trash size={14} />
            削除
          </button>
        </div>
      </Modal>
    </Section>
  );
}

function McpServerForm({
  draft: d,
  guilds,
  tokenProblem,
  busy,
  onChange,
  onSubmit,
}: {
  draft: Draft;
  guilds: GuildSummary[];
  tokenProblem: string | null;
  busy: boolean;
  onChange: (next: Draft) => void;
  onSubmit: () => void;
}) {
  const id = useId();
  const hasToken = !!d.current && d.current.token !== "none";
  // bot が抜けたサーバーなど、一覧に無い ID も外せるように並べる。
  const choices = [
    ...guilds.map((g) => ({ id: g.id, name: g.name })),
    ...(d.current?.guild_ids ?? [])
      .filter((g) => !guilds.some((x) => x.id === g))
      .map((g) => ({ id: g, name: g })),
  ];
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {!d.current && (
        <label className="field">
          <span className="field-name">名前</span>
          <input
            className="input mono"
            required
            maxLength={MCP_NAME_MAX}
            pattern="[a-z0-9][a-z0-9_\-]*"
            spellCheck={false}
            autoComplete="off"
            value={d.name}
            onChange={(e) => onChange({ ...d, name: e.target.value })}
          />
          <span className="field-hint">
            モデルがサーバーを選ぶときの名前です。英小文字・数字・ハイフン・アンダースコア、
            {MCP_NAME_MAX} 文字まで。後から変えられません。
          </span>
        </label>
      )}
      <label className="field">
        <span className="field-name">説明</span>
        <textarea
          className="textarea sm"
          maxLength={MCP_DESCRIPTION_MAX}
          rows={2}
          value={d.description}
          onChange={(e) => onChange({ ...d, description: e.target.value })}
        />
        <span className="field-hint">
          何について、どんなときに使うサーバーか。モデルは会話のはじめにこれを読み、使うかどうかを決めます。ダッシュボードを見る人にも見えます。
        </span>
      </label>
      <label className="field">
        <span className="field-name">URL</span>
        <input
          className="input mono"
          type="url"
          required
          maxLength={2048}
          spellCheck={false}
          placeholder="https://mcp.example.com/mcp"
          value={d.url}
          onChange={(e) => onChange({ ...d, url: e.target.value })}
        />
      </label>
      <div className="field">
        <span className="field-name" id={`${id}-token`}>
          合鍵（Bearer）
        </span>
        {hasToken && (
          <Seg
            labelledBy={`${id}-token`}
            value={d.tokenMode}
            options={[
              { value: "keep", label: "変えない" },
              {
                value: "replace",
                label: "入れ替える",
                disabled: tokenProblem !== null,
              },
              { value: "remove", label: "削除する" },
            ]}
            onChange={(tokenMode) => onChange({ ...d, tokenMode, token: "" })}
          />
        )}
        {d.tokenMode === "replace" && (
          <input
            className="input mono"
            type="password"
            aria-label="合鍵"
            autoComplete="new-password"
            minLength={MCP_TOKEN_MIN}
            maxLength={MCP_TOKEN_MAX}
            required={hasToken}
            disabled={tokenProblem !== null}
            placeholder={hasToken ? "" : "要らなければ空のまま"}
            value={d.token}
            onChange={(e) => onChange({ ...d, token: e.target.value })}
          />
        )}
        <span className="field-hint">
          {tokenProblem
            ? `${tokenProblem}。合鍵の要らないサーバーは登録できます。`
            : "この URL の接続先にだけ送ります。保存した後は、ここにも表示しません。"}
        </span>
      </div>
      <fieldset className="field mcp-guilds">
        <legend className="field-name">使えるサーバー</legend>
        {choices.length > 0 ? (
          <div className="mcp-guild-list">
            {choices.map((g) => (
              <label key={g.id}>
                <input
                  type="checkbox"
                  checked={d.guild_ids.includes(g.id)}
                  onChange={(e) =>
                    onChange({
                      ...d,
                      guild_ids: e.target.checked
                        ? [...d.guild_ids, g.id]
                        : d.guild_ids.filter((x) => x !== g.id),
                    })
                  }
                />
                <span>{g.name}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="muted">サーバーの一覧を読めませんでした。</p>
        )}
        <span className="field-hint">
          選んだサーバーでは、bot と話せる人なら誰でも使えます。1
          つも選ばなければ、どこでも使えません。
        </span>
      </fieldset>
      <div className="field">
        <span className="field-name" id={`${id}-enabled`}>
          有効
        </span>
        <BoolSeg
          labelledBy={`${id}-enabled`}
          value={d.enabled}
          onChange={(enabled) => onChange({ ...d, enabled })}
        />
      </div>
      <div className="modal-foot">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "送信中" : d.current ? "保存" : "登録"}
        </button>
      </div>
    </form>
  );
}
