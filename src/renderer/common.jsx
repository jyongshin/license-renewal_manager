import { useState } from "react";

export const api = window.renewalSettings;
export const run = (action, ...args) => api.run(action, ...args);
export const message = (error) => error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
export const values = (form) => Object.fromEntries(new FormData(form));
export const dateOnly = (value) => value?.slice(0, 10) ?? "—";
export const stamp = (value) => value?.slice(0, 16) ?? "—";
export const remaining = (today, end) => Math.round((Date.parse(end) - Date.parse(today)) / 86_400_000);

const tones = { "진행 중": "blue", "갱신 완료": "green", "갱신": "green", "성공": "green",
  "실패": "red", "미확인": "red", "예정": "yellow", "발송 중": "blue",
  // N07: Outlook draft states.
  "초안 생성": "yellow", "발송 확인": "green", "초안 삭제됨": "red" };

export function Badge({ children, round = false }) {
  return <span className={`badge ${tones[children] ?? "gray"} ${round ? "round" : ""}`}>{children}</span>;
}

export function Heading({ title, detail, children }) {
  return <header className="page-heading"><div><h1>{title}</h1>{detail && <p>{detail}</p>}</div>{children}</header>;
}

export function Field({ label, children, ...props }) {
  return <label className="field"><span>{label}</span>{children ?? <input {...props} />}</label>;
}

export function Grid({ headers, rows, empty = "표시할 항목이 없습니다." }) {
  return <div className="table-wrap"><table><thead><tr>{headers.map((title, i) => <th key={i}>{title}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map(({ id, cells }) => <tr key={id}>{cells.map((cell, i) => <td key={i}>{cell}</td>)}</tr>)
      : <tr><td colSpan={headers.length} className="empty">{empty}</td></tr>}</tbody></table></div>;
}

export function Form({ children, onSave, text = "저장", className = "", disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const fields = values(event.currentTarget);
    setBusy(true);
    setError("");
    try { await onSave(fields); } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  }
  return <form className={className} onSubmit={submit}>
    {children}{error && <p className="error" role="alert">{error}</p>}
    <div className="form-actions"><button className="primary" disabled={busy || disabled}>{busy ? "처리 중…" : text}</button></div>
  </form>;
}
