import { useEffect, useState } from "react";
import { Field, Grid, Heading, message, run } from "./common.jsx";

const statuses = ["신규", "변경", "중복 의심", "변경 없음", "오류"];
const tone = { "신규": "blue", "변경": "yellow", "중복 의심": "red", "변경 없음": "gray", "오류": "red" };

// N03: the administrator connects the Excel columns to program fields. The mapping is saved for next time.
function MappingPanel({ book, mapping, setMapping, onPreview, busy }) {
  const sample = (header) => {
    const index = book.sheet.headers.indexOf(header);
    return index >= 0 ? book.sheet.rows.find((row) => row.cells[index])?.cells[index] ?? "" : "";
  };
  return <section className="panel spaced">
    <h2>1. 엑셀 열 연결</h2>
    <p className="muted">엑셀의 어느 열이 프로그램의 어떤 항목인지 골라 주세요. 고른 내용은 저장되어 다음 가져오기에 다시 쓰입니다.</p>
    <div className="field-grid">{book.fields.map((field) => <Field key={field.key} label={`${field.label}${field.required ? " (필수)" : ""}`}>
      <select value={mapping[field.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [field.key]: e.target.value || undefined })}>
        <option value="">연결 안 함</option>
        {book.sheet.headers.map((header) => <option key={header} value={header}>{header}</option>)}
      </select>
      {mapping[field.key] && <small className="muted">예: {sample(mapping[field.key]) || "(빈 칸)"}</small>}
    </Field>)}</div>
    <p className="muted">갱신 여부는 갱신완료 → 갱신, 미갱신 → 미갱신, 갱신 도래 → 미확인으로 읽습니다. 이전 구매가가 0이면 가격 미입력으로 봅니다.</p>
    <div className="form-actions"><button className="primary" disabled={busy} onClick={onPreview}>미리보기</button></div>
  </section>;
}

// N03: 값이 다르면 기존 값과 새 값을 나란히 보여주고 관리자가 고른다. 기본은 기존 값 유지.
function Diffs({ row, decision, setDecision }) {
  if (!row.diffs.length) return <small className="muted">바뀐 값이 없습니다.</small>;
  const chosen = decision.fields ?? [];
  return <table className="diffs"><thead><tr><th>항목</th><th>기존 값</th><th>엑셀 값</th><th>새 값 사용</th></tr></thead>
    <tbody>{row.diffs.map((diff) => <tr key={diff.field}><td>{diff.label}</td><td>{diff.before}</td><td>{diff.after}</td>
      <td><input type="checkbox" aria-label={`${row.rowNo}행 ${diff.label} 새 값 사용`} checked={chosen.includes(diff.field)} onChange={(e) =>
        setDecision({ ...decision, fields: e.target.checked ? [...chosen, diff.field] : chosen.filter((f) => f !== diff.field) })} /></td></tr>)}
    </tbody></table>;
}

function Choice({ row, decision, setDecision }) {
  if (row.status === "오류") return <small>저장하지 않습니다.</small>;
  if (row.status === "변경 없음") return <small className="muted">저장할 내용이 없습니다.</small>;
  if (row.status === "신규") {
    return <select aria-label={`${row.rowNo}행 처리`} value={decision.action ?? (row.needsConfirm ? "" : "new")}
      onChange={(e) => setDecision({ action: e.target.value || undefined })}>
      {row.needsConfirm && <option value="">확인 필요</option>}
      <option value="new">{row.needsConfirm ? "확인했고 등록" : "새 계약으로 등록"}</option><option value="skip">건너뛰기</option>
    </select>;
  }
  if (row.status === "변경") {
    return <><select aria-label={`${row.rowNo}행 처리`} value={decision.action === "skip" ? "skip" : ""}
      onChange={(e) => setDecision(e.target.value ? { action: "skip" } : { fields: [] })}>
      <option value="">고른 항목만 반영</option><option value="skip">건너뛰기</option></select>
      {decision.action !== "skip" && <Diffs row={row} decision={decision} setDecision={setDecision} />}</>;
  }
  const value = decision.action === "link" || decision.action === "next" ? `${decision.action}:${decision.contractId}` : decision.action ?? "";
  return <>
    <select aria-label={`${row.rowNo}행 처리`} value={value} onChange={(e) => {
      const [action, id] = e.target.value.split(":");
      setDecision(action ? { action, contractId: id ? Number(id) : undefined, fields: [] } : {});
    }}>
      <option value="">처리 방법 선택</option>
      {row.candidates.map((c) => <option key={`link:${c.contractId}`} value={`link:${c.contractId}`}>
        같은 계약으로 연결 · #{c.contractId} {c.customer} / {c.product} ({c.end}, {c.source})</option>)}
      {row.candidates.filter((c) => c.canNext).map((c) => <option key={`next:${c.contractId}`} value={`next:${c.contractId}`}>
        다음 회차로 등록 · #{c.contractId} {c.customer} ({c.end} 다음)</option>)}
      <option value="new">별도 계약으로 등록</option>
      <option value="skip">건너뛰기</option>
    </select>
    {decision.action === "link" && row.contractId === decision.contractId && <Diffs row={row} decision={decision} setDecision={setDecision} />}
  </>;
}

// Links to contract pages are left out on purpose: leaving this page would discard the unsaved preview.
export function MarketplaceImport({ change }) {
  const [book, setBook] = useState(null);
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [decisions, setDecisions] = useState({});
  const [filter, setFilter] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!preview || !book) return;
    let stale = false;
    run("importPreview", book.sheet, mapping, decisions).then((result) => { if (!stale) setPreview(result); })
      .catch((error) => { if (!stale) setFeedback(message(error)); });
    return () => { stale = true; };
  }, [decisions]); // eslint-disable-line react-hooks/exhaustive-deps

  async function choose() {
    try {
      const file = await run("openWorkbook");
      if (!file) return;
      setBook(file); setMapping(file.mapping); setPreview(null); setDecisions({}); setFilter(""); setFeedback("");
    } catch (error) { setFeedback(message(error)); }
  }
  async function showPreview() {
    setBusy(true);
    try {
      setDecisions({});
      setPreview(await run("importPreview", book.sheet, mapping, {}));
      setFeedback("");
    } catch (error) { setFeedback(message(error)); } finally { setBusy(false); }
  }
  const decide = (rowNo, value) => setDecisions((old) => ({ ...old, [rowNo]: value }));
  const rows = preview?.rows ?? [];
  const counts = Object.fromEntries(statuses.map((s) => [s, rows.filter((row) => row.status === s).length]));
  const undecided = rows.filter((row) => {
    const d = decisions[row.rowNo] ?? {};
    return (row.status === "중복 의심" && !d.action) || (row.status === "신규" && row.needsConfirm && !d.action);
  });
  const sameDirect = rows.filter((row) => row.status === "중복 의심" && !decisions[row.rowNo]?.action &&
    row.candidates.length === 1 && row.candidates[0].fullMatch);

  async function save() {
    const pending = rows.filter((row) => {
      const d = decisions[row.rowNo] ?? {};
      if (d.action === "skip" || row.status === "오류" || row.status === "변경 없음") return false;
      return row.status !== "변경" || (d.fields ?? []).length;
    }).length;
    if (!pending) { setFeedback("저장할 행이 없습니다. 신규 행이나 새 값으로 바꿀 항목을 골라 주세요."); return; }
    if (!window.confirm(`${pending}개 행을 저장할까요? 오류 행과 건너뛴 행은 저장하지 않습니다.`)) return;
    setBusy(true);
    try {
      const result = await change("importApply", book.sheet, mapping, decisions);
      setFeedback(`저장했습니다 · 신규 ${result.created}건, 값 변경 ${result.updated}건, 기존 계약 연결 ${result.linked}건, 다음 회차 ${result.next}건`);
      setBook(null); setPreview(null); setDecisions({});
    } catch (error) { setFeedback(message(error)); } finally { setBusy(false); }
  }

  const shown = rows.filter((row) => !filter || row.status === filter);
  return <>
    <Heading title="엑셀 가져오기" detail="마켓플레이스에서 내려받은 엑셀을 기존 계약과 대조합니다. 저장하기 전에는 아무것도 바뀌지 않습니다.">
      <button className="primary" onClick={() => void choose()}>엑셀 파일 선택</button>
    </Heading>
    {feedback && <p className="info">{feedback}</p>}
    {book && <p className="muted">{book.sheet.fileName} · {book.sheet.rows.length}행 · 열 {book.sheet.headers.length}개</p>}
    {book && <MappingPanel book={book} mapping={mapping} setMapping={setMapping} onPreview={() => void showPreview()} busy={busy} />}
    {preview && <section className="panel spaced">
      <h2>2. 대조 결과</h2>
      <div className="filters">
        <button className={filter === "" ? "primary" : ""} onClick={() => setFilter("")}>전체 {rows.length}</button>
        {statuses.map((s) => <button key={s} className={filter === s ? "primary" : ""} onClick={() => setFilter(s)}>
          <span className={`badge ${tone[s]}`}>{s}</span> {counts[s]}</button>)}
      </div>
      {sameDirect.length > 0 && <p className="info">
        직접 등록한 계약과 네 항목(고객명·벤더·제품·종료일)이 모두 같은 행이 {sameDirect.length}개 있습니다.{" "}
        <button onClick={() => setDecisions((old) => ({ ...old, ...Object.fromEntries(sameDirect.map((row) =>
          [row.rowNo, { action: "link", contractId: row.candidates[0].contractId, fields: [] }])) }))}>모두 같은 계약으로 연결</button>
      </p>}
      <Grid headers={["행", "결과", "고객 · 벤더 · 제품", "종료일", "수량", "확인할 내용", "처리"]} rows={shown.map((row) => ({
        id: row.rowNo, cells: [row.rowNo, <span className={`badge ${tone[row.status]}`}>{row.status}</span>,
          row.data ? <>{row.data.customer}<small>{row.data.vendor} · {row.data.product}</small>
            {row.contractId && row.status !== "중복 의심" && <small>계약 #{row.contractId}</small>}</> : "—",
          row.data?.end ?? "—", row.data?.quantity ?? "—",
          <>{row.errors.map((e) => <small key={e} className="error">{e}</small>)}{row.notes.map((n) => <small key={n}>{n}</small>)}</>,
          <Choice row={row} decision={decisions[row.rowNo] ?? {}} setDecision={(value) => decide(row.rowNo, value)} />],
      }))} empty="선택한 결과의 행이 없습니다." />
      <div className="form-actions">
        {undecided.length > 0 && <span className="muted">처리 방법을 고르지 않은 행 {undecided.length}개</span>}
        <button className="primary" disabled={busy || undecided.length > 0} onClick={() => void save()}>저장</button>
      </div>
    </section>}
    {preview && <section className="panel spaced">
      <h2>엑셀에 없는 기존 계약 {preview.missing.length}건</h2>
      <p className="muted">'마켓플레이스에 없음'으로 표시만 합니다. 삭제하거나 종료 처리하지 않습니다.</p>
      <Grid headers={["계약", "고객 · 제품", "종료일", "출처"]} rows={preview.missing.map((m) => ({
        id: m.contractId, cells: [`#${m.contractId}`,
          `${m.customer} · ${m.vendor} / ${m.product}`, m.end, m.source],
      }))} empty="엑셀에 모든 진행 중 계약이 있습니다." />
    </section>}
  </>;
}
