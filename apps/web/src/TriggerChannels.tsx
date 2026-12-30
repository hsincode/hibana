import { useEffect, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { TRIGGER_CHANNELS_MAX } from "@hibana/shared/settings";
import { api } from "./api";
import type { Channel } from "./channels";
import { RowMark, Trace } from "./save";
import type { PatchFn } from "./settings";
import { Alert, Icon, Section } from "./ui";

const ROW = "g-trigger-channels";

/**
 * 人の発言すべてに bot が応答するチャンネル（#242）。メニューは選んでも閉じないので、
 * 続けて何個でも選べる。保存は 1 つ選ぶ・外すごとに、一覧を丸ごと送る。
 */
export function TriggerChannels({
  guildId,
  selected,
  threadOnly,
  patch,
}: {
  guildId: string;
  selected: string[];
  threadOnly: boolean;
  patch: PatchFn;
}) {
  // null は読み込み中。
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setChannels(null);
    setError("");
    // フォーラムは、投稿先の一覧（channels）とは別に返る。旧 API は返さない。
    api<{ channels: Channel[]; forums?: Channel[] }>(
      `/api/guilds/${guildId}/channels`,
    )
      .then((r) => {
        if (active) setChannels([...r.channels, ...(r.forums ?? [])]);
      })
      .catch((e) => {
        if (!active) return;
        setChannels([]);
        setError(String((e as Error).message ?? e));
      });
    return () => {
      active = false;
    };
  }, [guildId]);

  const full = selected.length >= TRIGGER_CHANNELS_MAX;
  const nameOf = (id: string) => {
    const known = channels?.find((c) => c.id === id);
    if (known) return `#${known.name}`;
    return channels === null || error ? id : `見つからないチャンネル（${id}）`;
  };
  const save = (next: string[]) => patch({ trigger_channels: next }, ROW);
  const toggle = (id: string) =>
    save(
      selected.includes(id)
        ? selected.filter((s) => s !== id)
        : [...selected, id],
    );

  return (
    <Section
      id="trigger-channels"
      title="トリガーチャンネル"
      desc="選んだチャンネルでは、メンションもトリガーワードもなしで、人の発言すべてに bot が応答します。スレッドとフォーラムの投稿も含みます。発言のたびにモデルを呼ぶので、発言の多いチャンネルでは利用料が増えます。先頭に // を付けた発言には応答しません。"
    >
      <div data-row={ROW}>
        <Trace k={ROW}>
          <div className="trig-group">
            {selected.length === 0 ? (
              <p className="muted">選んだチャンネルはありません。</p>
            ) : (
              <ul className="chips" aria-label="選んだチャンネル">
                {selected.map((id) => (
                  <li key={id} className="chip">
                    <span className="chip-text">{nameOf(id)}</span>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`${nameOf(id)} を外す`}
                      title="外す"
                      onClick={() => toggle(id)}
                    >
                      <Icon.close size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Trace>
        <div className="trig-form">
          <Dropdown.Root>
            <Dropdown.Trigger className="btn" disabled={!channels?.length}>
              <Icon.plus size={14} />
              {channels === null ? "読み込み中…" : "チャンネルを選ぶ"}
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content
                className="pop channel-menu"
                align="start"
                sideOffset={6}
                collisionPadding={12}
              >
                {(channels ?? []).map((c) => {
                  const checked = selected.includes(c.id);
                  return (
                    <Dropdown.CheckboxItem
                      key={c.id}
                      className="pop-item"
                      checked={checked}
                      disabled={!checked && full}
                      onCheckedChange={() => toggle(c.id)}
                      // 既定では選ぶと閉じる。
                      onSelect={(e) => e.preventDefault()}
                    >
                      <span className="grow">
                        {c.category
                          ? `${c.category} / #${c.name}`
                          : `#${c.name}`}
                      </span>
                      <Dropdown.ItemIndicator className="end">
                        <Icon.check size={14} />
                      </Dropdown.ItemIndicator>
                    </Dropdown.CheckboxItem>
                  );
                })}
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
          <RowMark k={ROW} />
        </div>
        {full && (
          <p className="field-hint">
            選べるのは {TRIGGER_CHANNELS_MAX} 個までです。
          </p>
        )}
        {threadOnly && selected.length > 0 && (
          <p className="field-hint">
            thread-only が on
            の間は、選んだチャンネルのスレッドの中だけで応答します。
          </p>
        )}
        {error && <Alert>チャンネルの一覧を読めません: {error}</Alert>}
      </div>
    </Section>
  );
}
