const register = document.querySelector("#contract-register");
const respond = document.querySelector("#record-response");
const renew = document.querySelector("#renew-term");
const add = document.querySelector("#add-license");
const endContract = document.querySelector("#end-contract");
const notices = document.querySelector("#notice-list");
const history = document.querySelector("#contract-history");
const status = document.querySelector("#presentation-status");
let contract;
let term;

function show(id, value) {
  document.querySelector(`#${id}`).textContent = value;
}

function appendHistory(note) {
  const item = document.createElement("li");
  item.textContent = note;
  history.prepend(item);
}

function render() {
  document.querySelector("#empty-term").hidden = true;
  document.querySelector("#empty-schedule").hidden = true;
  document.querySelector("#term-details").hidden = false;
  notices.hidden = false;
  show("contract-name", `${contract.customer} · ${contract.product} · ${contract.account}`);
  show("term-number", `${term.number}회차 · ${term.closed ? "종료" : "진행 중"}`);
  show("term-period", `${term.start} ~ ${term.end}`);
  show("term-quantity", `최초 ${term.baseQuantity}개 + 추가 ${term.addedQuantity}개`);
  show("term-response", term.response);
  respond.elements.namedItem("response").value = term.response;
  add.hidden = term.closed;
  respond.hidden = term.closed;
  renew.hidden = term.closed || term.response !== "갱신";
  endContract.hidden = term.closed || term.response !== "미갱신";
  if (!renew.hidden) renew.elements.namedItem("quantity").value = term.baseQuantity + term.addedQuantity;
  notices.replaceChildren(...Object.entries(term.notices).map(([type, date]) => {
    const line = document.createElement("li");
    // P10, P15: an answered reminder is cancelled; D-10 eligibility is checked at send time.
    const noticeStatus = term.closed || (type.startsWith("D-15") && term.reminderCancelled) ? "취소"
      : type.startsWith("D-10") && term.response !== "미확인" ? "현재 발송 대상 아님" : "예정";
    line.textContent = `${type} · ${date} 10:00 KST · ${noticeStatus}`;
    return line;
  }));
}

async function createTerm(number, start, years, baseQuantity) {
  const { end, notices } = await window.mailDemo.calculatePresentation(start, years);
  return {
    number, start, end, notices, baseQuantity, addedQuantity: 0,
    response: "미확인", reminderCancelled: false, closed: false,
  };
}

register.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (contract) return;
  const fields = new FormData(register);
  const entries = Object.fromEntries(fields);
  const initial = { customer: entries.customer.trim(), product: entries.product.trim(), account: entries.account.trim() };
  if (Object.values(initial).some((value) => !value)) {
    status.textContent = "고객사, 제품, 대표 계정을 입력해 주세요.";
    return;
  }
  const controls = Array.from(register.elements);
  for (const control of controls) control.disabled = true;
  try {
    const years = Number(entries.years);
    term = await createTerm(1, entries.start, years, Number(entries.quantity));
    contract = { ...initial, years };
    history.replaceChildren();
    appendHistory(`1회차 등록 · ${term.start} ~ ${term.end}`);
    status.textContent = "계약을 등록했습니다. 추가 라이선스나 고객 응답을 기록할 수 있습니다.";
    render();
  } catch {
    for (const control of controls) control.disabled = false;
    status.textContent = "시작일과 갱신 주기를 확인해 주세요.";
  }
});

add.addEventListener("click", () => {
  term.addedQuantity += 1;
  appendHistory(`${term.number}회차 · 라이선스 1개 추가 · 종료일 ${term.end}`);
  status.textContent = "추가 라이선스를 현재 회차에 묶었습니다.";
  render();
});

respond.addEventListener("submit", (event) => {
  event.preventDefault();
  term.response = new FormData(respond).get("response");
  if (term.response !== "미확인") term.reminderCancelled = true;
  appendHistory(`${term.number}회차 · 고객 응답 ${term.response} 기록`);
  status.textContent = "고객 응답을 기록했습니다.";
  render();
});

renew.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (term.response !== "갱신") return;
  const quantity = Number(new FormData(renew).get("quantity"));
  const previous = term;
  const controls = document.querySelector("#term-details");
  controls.inert = true;
  try {
    term = await createTerm(previous.number + 1, previous.end, contract.years, quantity);
    appendHistory(`${previous.number}회차 갱신 완료 · ${term.number}회차 생성 · ${term.start} ~ ${term.end}`);
    status.textContent = "다음 회차를 만들고 안내 일정을 계산했습니다.";
    render();
  } catch {
    status.textContent = "다음 회차를 계산하지 못했습니다.";
  } finally {
    controls.inert = false;
  }
});

endContract.addEventListener("click", () => {
  term.closed = true;
  appendHistory(`${term.number}회차 미갱신 종료`);
  status.textContent = "미갱신으로 종료했습니다.";
  render();
});
