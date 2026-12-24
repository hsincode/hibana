import { useEffect, useId, useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import type { GuildSummary } from "./api";
import { GUILD_PAGES, guildPath } from "./nav";
import { Avatar, Badge, Icon, cdnUrl } from "./ui";

/**
 * サーバーの切替。サーバーの見出しの右に置く。名前か ID で絞り込み、同じページのまま別のサーバーへ移る。
 * 入力欄のある一覧なので、メニューではなく絞り込みつきの選択肢として組んである
 * （入力欄にフォーカスを置いたまま、↑ ↓ で候補を選ぶ）。
 */
export function GuildSwitcher({
  guilds,
  currentId,
  name,
}: {
  guilds: GuildSummary[];
  currentId: string;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const nav = useNavigate();
  const sub = useMatch("/g/:id/*")?.params["*"] ?? "";
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  const needle = query.trim().toLowerCase();
  // ID でも探せるようにする（同名サーバーの区別に要る）
  const shown = needle
    ? guilds.filter(
        (g) => g.name.toLowerCase().includes(needle) || g.id.includes(needle),
      )
    : guilds;
  const active = Math.min(index, Math.max(shown.length - 1, 0));

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(
      Math.max(
        guilds.findIndex((g) => g.id === currentId),
        0,
      ),
    );
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function pick(g: GuildSummary | undefined) {
    if (!g) return;
    close(true);
    // 同じ種類のページのまま、別のサーバーへ移る。
    const page = GUILD_PAGES.some((p) => p.path === sub) ? sub : "";
    nav(guildPath(g.id, page));
  }

  return (
    <div className="switcher" ref={root}>
      <button
        ref={button}
        type="button"
        className="btn guild-switch"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`サーバーを切り替える（今は ${name}）`}
        onClick={() => setOpen(!open)}
      >
        <span className="guild-switch-text">サーバーを切り替える</span>
        <Icon.updown />
      </button>
      {open && (
        <div
          className="pop"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close(true);
            }
          }}
        >
          <label className="search">
            <span className="sr">サーバーを探す</span>
            <Icon.search />
            <input
              className="input"
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                shown.length ? `${listId}-${active}` : undefined
              }
              placeholder="名前 / ID で絞り込み"
              autoComplete="off"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (shown.length)
                    setIndex(
                      (active +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        shown.length) %
                        shown.length,
                    );
                } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pick(shown[active]);
                } else if (e.key === "Tab") {
                  setOpen(false);
                }
              }}
            />
          </label>
          <div
            className="switch-list"
            id={listId}
            ref={list}
            role="listbox"
            aria-label="サーバー"
          >
            {shown.map((g, i) => (
              <button
                key={g.id}
                type="button"
                className={`pop-item${i === active ? " is-active" : ""}${g.id === currentId ? " is-current" : ""}`}
                role="option"
                id={`${listId}-${i}`}
                aria-selected={i === active}
                tabIndex={-1}
                onClick={() => pick(g)}
              >
                <Avatar
                  small
                  src={cdnUrl("icons", g.id, g.icon)}
                  name={g.name}
                />
                <span className="grow">{g.name}</span>
                {(g.bot_disabled || g.id === currentId) && (
                  <span className="end">
                    {g.bot_disabled && <Badge tone="danger">停止中</Badge>}
                    {g.id === currentId && (
                      <>
                        <Icon.check size={14} />
                        <span className="sr">今のサーバー</span>
                      </>
                    )}
                  </span>
                )}
              </button>
            ))}
            {shown.length === 0 && (
              <div className="pop-label">一致するサーバーがない</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
