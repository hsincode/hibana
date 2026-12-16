import { apiUrl } from "./api";
import { ThemeMenu } from "./controls";
import { Icon, useDocumentTitle } from "./ui";

/** ログイン: 画面の中央に 1 枚のカード（#204）。動き続けるものは置かない。 */
export function Login() {
  useDocumentTitle("ログイン");
  return (
    <div className="login">
      <div className="login-theme">
        <ThemeMenu bordered />
      </div>
      <main className="login-card card">
        <span className="login-mark">
          <Icon.logo size={28} />
        </span>
        <div>
          <p className="eyebrow">Discord ワークスペース</p>
          <h1>Hibana</h1>
          <p className="sub">
            サーバーごとのモデル・エージェント・成果物を、ここで管理します。
          </p>
        </div>
        <a className="btn btn-primary" href={apiUrl("/auth/discord")}>
          <Icon.discord />
          Discord でログイン
        </a>
        <p className="login-foot">Discord アカウントで安全にログイン</p>
      </main>
    </div>
  );
}
