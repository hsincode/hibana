import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  NavLink,
  useLocation,
  useMatch,
  useNavigate,
} from "react-router-dom";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  api,
  apiCached,
  clearApiCache,
  invalidateApi,
  type GuildSummary,
  type Me,
} from "./api";
import { ThemeMenu } from "./controls";
import { Palette, type PaletteNavState } from "./Palette";
import { SaveStatus, SaveStatusContext, type SaveState } from "./save";
import { BotSyncTrackContext, useBotSync } from "./sync";
import { Avatar, Badge, Icon, ToastArea, cdnUrl, useToasts } from "./ui";

/* ============================================================
   シェル: 貼り付くヘッダー（ロゴ・ナビ・保存の状態・検索・外観・アカウント）と本文。
   サイドバーは無い（#204）。サーバーの 7 ページは、サーバーの見出しの下のタブ帯で移る（Guild.tsx）。
   1000px 以下では、ナビはヘッダーの 2 段目に下り、その中で横に送る（引き出しは無い）。
   ============================================================ */

const LAST_GUILD_KEY = "hibana-guild";

/**
 * サーバーの一覧を読み直す。サーバーを止めた・再開したあとに呼ぶと、
 * コマンドパレットの「停止中」が追いつく（#64）。
 */
export const ReloadGuildsContext = createContext<() => void>(() => {});
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function readLastGuild(): string | null {
  try {
    return localStorage.getItem(LAST_GUILD_KEY);
  } catch {
    return null;
  }
}

/** 「今のサーバー」。サーバーの外のページでは、最後に見ていたサーバー（パレットと /skills が使う）。 */
export function useCurrentGuild(guilds: GuildSummary[]): {
  id: string | undefined;
  guild: GuildSummary | undefined;
  /** URL が指しているサーバー（サーバーのページにいるときだけ）。 */
  routeId: string | undefined;
} {
  const routeId = useMatch("/g/:id/*")?.params.id;
  const [last, setLast] = useState(readLastGuild);
  useEffect(() => {
    if (!routeId) return;
    setLast(routeId);
    try {
      localStorage.setItem(LAST_GUILD_KEY, routeId);
    } catch {
      /* Storage can be unavailable in private browsers. */
    }
  }, [routeId]);
  const id =
    routeId ??
    (guilds.some((g) => g.id === last) ? (last ?? undefined) : guilds[0]?.id);
  return { id, guild: guilds.find((g) => g.id === id), routeId };
}

export function Shell({
  me,
  onLogout,
  children,
}: {
  me: Me;
  onLogout: () => void;
  children: ReactNode;
}) {
  const nav = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [save, setSave] = useState<SaveState | null>(null);
  const { toasts: syncToasts, push: pushSyncToast } = useToasts();
  const { state: botSync, track: trackBotSync } = useBotSync(() =>
    pushSyncToast("ok", "設定が bot に反映されました"),
  );
  const navigation = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const current = useCurrentGuild(guilds);

  const loadGuilds = useCallback(() => {
    apiCached<{ guilds: GuildSummary[] }>("/api/guilds")
      .then((r) => setGuilds(r.guilds))
      .catch(() => undefined);
  }, []);
  useEffect(loadGuilds, [loadGuilds]);
  const reloadGuilds = useCallback(() => {
    invalidateApi("/api/guilds");
    loadGuilds();
  }, [loadGuilds]);

  /* ---------- コマンドパレット ---------- */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // パレットでページを選んだあとは、本文へフォーカスを送る（設定項目のときは、その行が受け取る）。
  useEffect(() => {
    if ((location.state as PaletteNavState | null)?.focusMain)
      main.current?.focus({ preventScroll: true });
  }, [location.key]);

  // 狭い幅ではナビが横に送れる帯になる。現在地が帯の外にあれば、見える位置へ送る。
  useEffect(() => {
    const link =
      navigation.current?.querySelector<HTMLElement>("[aria-current]");
    if (
      link &&
      navigation.current!.scrollWidth > navigation.current!.clientWidth
    )
      link.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [location.pathname, me]);

  async function logout() {
    setBusy(true);
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      // 別アカウントで入り直したときに前のセッションの結果を出さない
      clearApiCache();
      setBusy(false);
      onLogout();
      nav("/login");
    }
  }

  const inGuild = !!current.routeId;
  const link = (to: string, label: string, end = false) => (
    <NavLink key={to} to={to} end={end}>
      {label}
    </NavLink>
  );

  return (
    <BotSyncTrackContext.Provider value={trackBotSync}>
      <SaveStatusContext.Provider value={setSave}>
        <a className="skip-link" href="#main-content">
          メインコンテンツへ
        </a>
        <header className="topbar">
          <div className="topbar-in">
            <Link to="/" className="brand" aria-label="Hibana サーバー一覧へ">
              <Icon.logo className="brand-mark" />
              <span className="brand-name">hibana</span>
            </Link>
            <nav
              ref={navigation}
              id="main-navigation"
              className="site-nav"
              aria-label="メイン"
            >
              {/* サーバーの中のページでも「サーバー」を現在地として示す（そのページ自体はタブ帯が示す）。 */}
              <Link
                to="/"
                aria-current={
                  location.pathname === "/"
                    ? "page"
                    : inGuild
                      ? "true"
                      : undefined
                }
              >
                サーバー
              </Link>
              {link("/me", "マイ設定")}
              {link("/artifacts", "成果物")}
              {/* 利用料は全ユーザーが見られる（#85）。古い API はフラグを返さないことがある。 */}
              {me.can_view_analytics && link("/analytics", "利用料")}
              {/* 全体の設定（#161）は誰でも見られ、Moderator 以上が変える。 */}
              {link("/settings", "全体の設定")}
              {me.can_manage_users && (
                <>
                  <span className="site-nav-sep" aria-hidden="true" />
                  {link("/users", "ユーザー")}
                  {link("/models", "モデル")}
                </>
              )}
            </nav>

            <div className="topbar-end">
              <SaveStatus state={save} botSync={botSync} />
              <button
                type="button"
                className="palette-btn"
                aria-label="検索・移動（コマンドパレット）"
                aria-haspopup="dialog"
                onClick={() => setPaletteOpen(true)}
              >
                <Icon.search />
                <span>検索・移動</span>
                <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
              </button>
              <ThemeMenu />
              <Dropdown.Root>
                <Dropdown.Trigger
                  className="account-btn"
                  aria-label="アカウントメニュー"
                >
                  <Avatar
                    small
                    round
                    src={cdnUrl("avatars", me.id, me.avatar)}
                    name={me.username}
                  />
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content
                    className="pop"
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                  >
                    <Dropdown.Label className="pop-label">
                      <strong>{me.username}</strong>
                      <Badge>{me.role}</Badge>
                    </Dropdown.Label>
                    <Dropdown.Separator className="pop-sep" />
                    <Dropdown.Item className="pop-item" asChild>
                      <Link to="/me">
                        <Icon.user />
                        <span className="grow">マイ設定</span>
                      </Link>
                    </Dropdown.Item>
                    <Dropdown.Item
                      className="pop-item is-danger"
                      disabled={busy}
                      onSelect={() => void logout()}
                    >
                      <Icon.logout />
                      <span className="grow">ログアウト</span>
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            </div>
          </div>
        </header>

        <main ref={main} id="main-content" className="main" tabIndex={-1}>
          <ReloadGuildsContext.Provider value={reloadGuilds}>
            {children}
          </ReloadGuildsContext.Provider>
        </main>

        <Palette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          guilds={guilds}
          currentId={current.id}
          me={me}
        />
        {syncToasts.length > 0 && <ToastArea toasts={syncToasts} />}
      </SaveStatusContext.Provider>
    </BotSyncTrackContext.Provider>
  );
}
