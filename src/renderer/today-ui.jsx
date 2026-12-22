import { Badge, Heading, remaining } from "./common.jsx";

// N02: 오늘 처리할 일. 그룹 순서와 제목은 AGENTS.md N02의 순서를 따른다.
const groups = [
  [1, "종료일이 지났는데 응답이 미확인인 건"],
  [2, "다음 연락일이 오늘이거나 지난 건"],
  [3, "D-30 · D-15 · D-10 단계에 들어온 미확인 건"],
  [4, "담당 영업자나 필수 정보가 비어 있는 건"],
];

function left(today, end) {
  const days = remaining(today, end);
  return days >= 0 ? `D-${days}` : `${-days}일 지남`;
}

export function Today({ data, open, go }) {
  const tasks = data.tasks ?? [];
  return <>
    <Heading title="오늘 처리할 일" detail={`${data.today} · 한국 시간 · 총 ${tasks.length}건`}>
      <button className="primary" onClick={() => go("new")}>＋ 계약 등록</button>
    </Heading>
    {!tasks.length && <p className="info">오늘 처리할 일이 없습니다.</p>}
    {groups.map(([group, title]) => {
      const items = tasks.filter((task) => task.group === group);
      if (!items.length) return null;
      return <section key={group} className="panel spaced today-group">
        <div className="section-heading"><h2>{group}. {title}</h2><span className="muted">{items.length}건</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>고객사</th><th>벤더 / 제품</th><th>종료일</th><th>남은 기간</th><th>응답</th>
            <th>담당 영업자</th><th>처리할 이유</th></tr></thead>
          <tbody>{items.map(({ row, reasons }) => <tr key={row.termId}>
            <td><button className="link" onClick={() => open(row.id)}>{row.customer}</button></td>
            <td>{row.vendor} / {row.product}</td>
            <td>{row.end}</td>
            <td>{left(data.today, row.end)}</td>
            <td><Badge round>{row.response}</Badge></td>
            <td>{row.salesName ?? <span className="muted">미지정</span>}</td>
            <td><ul className="reasons">{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></td>
          </tr>)}</tbody>
        </table></div>
      </section>;
    })}
  </>;
}
