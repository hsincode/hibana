import { modelName } from "@hibana/shared/catalog";
import { subagentModePatch } from "@hibana/shared/settings";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { guildBrief } from "./Agent";
import {
  api,
  apiCached,
  type Catalog,
  type GuildSummary,
  type Me,
  type Preset,
} from "./api";
import {
  Alert,
  Avatar,
  Badge,
  Empty,
  Icon,
  ProviderTile,
  Seg,
  Skeleton,
  cdnUrl,
  providerMeta,
  useDocumentTitle,
} from "./ui";

/* ============================================================
   サーバー一覧（#204）
   「モデル別」は、同じモデルを使うサーバーを 1 行にまとめる。「一覧」は名前の順に並べる。
   利用料を見られる人には、今月の予算のカードを横に出す。
   ============================================================ */

type Scope = "all" | "manage" | "view";
type View = "board" | "list";

const VIEW_KEY = "hibana-home-view";

function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "board";
  } catch {
    return "board";
  }
}

/**
 * 行のラベルの色。プロバイダーの系統で 4 色に分け、どれでもないものは無彩色にする。
 * 色だけでは区別させない（ラベルにプロバイダーの名前を必ず書く）。
 */
const TONES: Record<string, "a" | "b" | "c" | "d"> = {
  anthropic: "a",
  anthropic_workspace: "a",
  claude_max: "a",
  claude_kiro: "a",
  codex_plus: "b",
  codex_pro: "b",
  chatgpt: "b",
  codex_gemini: "c",
  grok_free: "d",
  grok_heavy: "d",
};

type Group = {
  key: string;
  provider: string | undefined;
  model: string | null;
  guilds: GuildSummary[];
};

export function GuildList() {
  const [guilds, setGuilds] = useState<GuildSummary[] | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [view, setView] = useState<View>(readView);
  useDocumentTitle("サーバー一覧");

  useEffect(() => {
    apiCached<{ guilds: GuildSummary[] }>("/api/guilds")
      .then((r) => setGuilds(r.guilds))
      .catch((e) => setErr(String(e.message ?? e)));
    // カタログはプロバイダマークの解決にだけ使うので、失敗しても一覧は出す
    apiCached<Catalog>("/api/catalog")
      .then((c) => setPresets(c.presets))
      .catch(() => undefined);
    // 予算のカードを出すかどうかにだけ使う（App が読んだものを使い回す）。
    apiCached<Me>("/api/me")
      .then(setMe)
      .catch(() => undefined);
  }, []);

  /**
   * model 文字列 -> provider。同名 model が複数プロバイダにある場合は特定しない。
   * `provider` を返さない旧 API 用で、返ってきたときはそちらを使う。
   */
  const providerOf = (g: GuildSummary): string | undefined => {
    if (g.provider) return g.provider;
    if (!g.preset) return undefined;
    const hits = presets.filter(
      (p) => (p.model ?? p.label.split("/").pop()?.trim()) === g.preset,
    );
    const uniq = new Set(hits.map((h) => h.provider));
    return uniq.size === 1 ? hits[0]?.provider : undefined;
  };

  // 見るだけのサーバーがあるか（#166）。旧 API は can_manage を返さないので、分けない。
  const manageable = guilds?.filter((g) => g.can_manage !== false).length ?? 0;
  const viewOnly = (guilds?.length ?? 0) - manageable;

  const shown = useMemo(() => {
    if (!guilds) return null;
    const needle = q.trim().toLowerCase();
    return guilds.filter((g) => {
      if (scope === "manage" && g.can_manage === false) return false;
      if (scope === "view" && g.can_manage !== false) return false;
      // ID でも探せるようにする（同名サーバーの区別に要る）
      return (
        !needle ||
        g.name.toLowerCase().includes(needle) ||
        g.id.includes(needle)
      );
    });
  }, [guilds, q, scope]);

  // 同じプロバイダーの同じモデルを 1 行に。サーバーの多い行を上にする。
  const groups = useMemo(() => {
    if (!shown) return [];
    const byKey = new Map<string, Group>();
    for (const g of shown) {
      const provider = providerOf(g);
      const key = `${provider ?? ""}\n${g.preset ?? ""}`;
      const group = byKey.get(key) ?? {
        key,
        provider,
        model: g.preset,
        guilds: [],
      };
      group.guilds.push(g);
      byKey.set(key, group);
    }
    return [...byKey.values()].sort(
      (a, b) =>
        // モデルを選んでいないサーバーの行は最後
        Number(a.model === null) - Number(b.model === null) ||
        b.guilds.length - a.guilds.length,
    );
  }, [shown, presets]);

  const pickView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* Storage can be unavailable in private browsers. */
    }
  };

  const tile = (g: GuildSummary, withModel: boolean) => {
    const provider = providerOf(g);
    // 旧 API は effort とモードを返さない。そのときはモデルの名前だけを出す。
    const brief =
      g.preset && g.subagent_mode
        ? guildBrief({
            selection: { provider, model: g.preset },
            effort: g.effort,
            ...subagentModePatch(g.subagent_mode),
            jev_enabled: g.jev_enabled,
          })
        : null;
    return (
      <Link to={`/g/${g.id}`} className="guild-card">
        <Avatar src={cdnUrl("icons", g.id, g.icon)} name={g.name} />
        <span className="body">
          <span className="name">{g.name}</span>
          <span className="meta">
            {g.preset ? (
              <>
                <ProviderTile provider={provider} small />
                <span className="meta-text">
                  {(withModel || !brief) && (
                    <span className="model">
                      {modelName({ provider, model: g.preset })}
                    </span>
                  )}
                  {brief && <span>{brief}</span>}
                </span>
              </>
            ) : (
              <span>モデルを選んでいません</span>
            )}
          </span>
        </span>
        {(g.bot_disabled || g.member === false || g.can_manage === false) && (
          <span className="marks">
            {g.bot_disabled && <Badge tone="danger">停止中</Badge>}
            {/* Moderator 以上には、参加していないサーバーも並ぶ（#64）。 */}
            {g.member === false && <span className="tag">参加していない</span>}
            {g.can_manage === false && <span className="tag">見るだけ</span>}
          </span>
        )}
      </Link>
    );
  };

  const showBudget = me?.can_view_analytics === true;
  const body = (
    <>
      {guilds && guilds.length > 0 && (
        <div className="home-tools">
          {viewOnly > 0 && (
            <Seg
              label="表示するサーバー"
              value={scope}
              options={[
                { value: "all", label: "すべて", count: guilds.length },
                { value: "manage", label: "管理できる", count: manageable },
                { value: "view", label: "見るだけ", count: viewOnly },
              ]}
              onChange={setScope}
            />
          )}
          <label className="search head-search">
            <Icon.search />
            <input
              className="input"
              type="search"
              value={q}
              placeholder="名前 / ID で絞り込み"
              aria-label="サーバーを絞り込み"
              autoComplete="off"
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <div className="seg-view">
            <Seg
              label="並べ方"
              value={view}
              options={[
                { value: "board", label: "モデル別" },
                { value: "list", label: "一覧" },
              ]}
              onChange={pickView}
            />
          </div>
        </div>
      )}

      {err && <Alert>{err}</Alert>}

      {!guilds && !err && (
        <div className="guild-grid">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={66} />
          ))}
        </div>
      )}

      {shown && shown.length === 0 && (
        <Empty
          title={
            q || scope !== "all"
              ? "一致するサーバーがない"
              : "まだサーバーがない"
          }
          body={
            q || scope !== "all"
              ? "検索語か絞り込みを変えてみて。"
              : "ボットをサーバーに招待すると、ここに出てきます。"
          }
        />
      )}

      {shown && shown.length > 0 && view === "board" && (
        <div className="board">
          {groups.map((group) => (
            <section
              key={group.key}
              className="board-row"
              aria-label={
                group.model
                  ? `${modelName({ provider: group.provider, model: group.model })}（${providerMeta(group.provider).label}）`
                  : "モデルを選んでいないサーバー"
              }
            >
              <div
                className="board-label"
                data-tone={
                  (group.provider && TONES[group.provider]) || undefined
                }
              >
                <h2 className="board-model">
                  {group.model
                    ? modelName({
                        provider: group.provider,
                        model: group.model,
                      })
                    : "env 既定"}
                </h2>
                <span className="board-provider">
                  {group.model
                    ? providerMeta(group.provider).label
                    : "bot の環境変数"}
                </span>
                <span className="board-count">
                  {group.guilds.length} サーバー
                </span>
              </div>
              <ul className="board-tiles">
                {group.guilds.map((g) => (
                  <li key={g.id}>{tile(g, false)}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {shown && shown.length > 0 && view === "list" && (
        <ul className="guild-grid">
          {shown.map((g) => (
            <li key={g.id}>{tile(g, true)}</li>
          ))}
        </ul>
      )}
    </>
  );

  return (
    <div className="page is-wide">
      <header className="page-head">
        <p className="eyebrow">Hibana ・ ダッシュボード</p>
        <h1>サーバー</h1>
        <p className="lead">
          {!guilds
            ? "ボットが入っているサーバーを読み込み中…"
            : viewOnly > 0
              ? `${guilds.length} 件のサーバーを開けます。設定を変えられるのは ${manageable} 件で、残りは見るだけです。`
              : `${guilds.length} 件のサーバーを開けます。`}
        </p>
      </header>

      {showBudget ? (
        <HomeBudget>{body}</HomeBudget>
      ) : (
        <div className="cols-main">{body}</div>
      )}
    </div>
  );
}

/* ---------- 今月の予算（利用料を見られる人だけ） ---------- */

/** GET /api/analytics/cost と /today のうち、カードが読む値。金額の計算は API がする。 */
type CostMonth = {
  configured: true;
  month: string;
  monthly_budget_usd: number;
  daily_guideline_usd: number;
  spent_usd: number;
  remaining_usd: number;
};
type CostToday = { configured: true; cost_usd: number };

const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const usd = (n: number) => usdFormat.format(n);

/**
 * 一覧の横に、Anthropic の今月の予算の残りを出す。読むのは利用料のページと同じ API で、
 * 開いたときに 1 度だけ読む（読み直しは利用料のページでする）。Admin API のキーが無いときと、
 * 取得に失敗したときは、カードを出さずに一覧を全幅にする。
 */
function HomeBudget({ children }: { children: ReactNode }) {
  const [month, setMonth] = useState<CostMonth | null | undefined>(undefined);
  const [today, setToday] = useState<CostToday | null>(null);
  const headingId = useId();

  useEffect(() => {
    let cancelled = false;
    api<CostMonth | { configured: false }>("/api/analytics/cost")
      .then((r) => {
        if (!cancelled) setMonth(r.configured ? r : null);
      })
      .catch(() => {
        if (!cancelled) setMonth(null);
      });
    api<CostToday | { configured: false }>("/api/analytics/today")
      .then((r) => {
        if (!cancelled) setToday(r.configured ? r : null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (month === null) return <div className="cols-main">{children}</div>;

  const over = !!month && month.remaining_usd < 0;
  const used = month
    ? Math.min(Math.max(month.spent_usd / month.monthly_budget_usd, 0), 1)
    : 0;
  const [year, mon] = (month?.month ?? "").split("-").map(Number);
  return (
    <div className="cols">
      <aside
        className="card home-budget cols-aside"
        aria-labelledby={headingId}
      >
        <p className="eyebrow">
          Anthropic{month ? ` ・ ${year}年${mon}月` : ""}
        </p>
        <h2 id={headingId}>今月の予算</h2>
        {!month ? (
          <Skeleton height={148} />
        ) : (
          <>
            <div className="home-budget-hero">
              <span className="home-budget-label">今月の残り</span>
              <strong className={`home-budget-value${over ? " is-neg" : ""}`}>
                {over
                  ? `−${usd(-month.remaining_usd)}`
                  : usd(month.remaining_usd)}
              </strong>
            </div>
            <div
              className={`use-track${over ? " is-over" : ""}`}
              role="meter"
              aria-label="予算のうち使った割合"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(used * 100)}
            >
              <span className="use-fill" style={{ width: `${used * 100}%` }} />
            </div>
            <p className="home-budget-note">
              月の予算 {usd(month.monthly_budget_usd)} のうち{" "}
              {usd(month.spent_usd)} を使用（確定した日まで）
              {over && "。予算を超えています"}
            </p>
            <dl className="home-budget-rows">
              {today && (
                <div>
                  <dt>今日の推計</dt>
                  <dd>{usd(today.cost_usd)}</dd>
                </div>
              )}
              <div>
                <dt>1日の目安</dt>
                <dd>{usd(month.daily_guideline_usd)}</dd>
              </div>
            </dl>
          </>
        )}
        <Link className="home-budget-link" to="/analytics">
          利用料を見る
          <Icon.chevronRight size={14} />
        </Link>
      </aside>
      <div className="cols-main">{children}</div>
    </div>
  );
}
