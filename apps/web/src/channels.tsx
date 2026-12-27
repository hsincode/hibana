import { Select } from "./controls";

/** `GET /api/guilds/:id/channels` の 1 件。 */
export type Channel = { id: string; name: string; category: string | null };

/** サーバーのチャンネルを 1 つ選ぶ。`null` は読み込み中。 */
export function ChannelSelect({
  id,
  value,
  channels,
  none = "選んでください",
  prefix = "#",
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  channels: Channel[] | null;
  /** 何も選んでいないときの文。 */
  none?: string;
  prefix?: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const known = channels?.some((c) => c.id === value);
  return (
    <Select
      id={id}
      value={value}
      disabled={disabled || channels === null}
      onValueChange={onChange}
    >
      <option value="">{channels === null ? "読み込み中…" : none}</option>
      {value && channels !== null && !known && (
        <option value={value}>見つからないチャンネル（{value}）</option>
      )}
      {(channels ?? []).map((c) => (
        <option key={c.id} value={c.id}>
          {c.category
            ? `${c.category} / ${prefix}${c.name}`
            : `${prefix}${c.name}`}
        </option>
      ))}
    </Select>
  );
}
