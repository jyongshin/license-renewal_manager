import { calculateEndDate, calculateNoticeDates, getKstDate, getKstTimestamp } from "../shared/renewal-dates.ts";
import { isEmail } from "./mail/address.ts";
import type { NoticeStore } from "./scheduler/notice-store.ts";
import { buildTodayTasks, reasonCodes, responses } from "./today.ts";
import {
  classifyRows, importFields, parseRow, planImport, suggestMapping,
  type Decision, type ExistingTerm, type FieldKey, type ImportRecord, type Mapping,
} from "./import-match.ts";

import { OWN_COMPANY } from "./import-match.ts";
import { summarizeMonth, validMonth, type ReportTerm } from "./report.ts";
import { buildPreparation, type PrepLicense, type PrepResponse, type PrepTerm } from "./preparation.ts";

export interface SheetInput { fileName: string; headers: string[]; rows: { rowNo: number; cells: string[] }[] }

type Value = string | number | null;
interface Database {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...args: Value[]): unknown[];
    get(...args: Value[]): unknown;
    run(...args: Value[]): { changes: number | bigint };
  };
}

export interface ContractInput {
  vendor: string; product: string; customer: string; partner?: string; account?: string;
  contactName?: string; to?: string; salesName?: string; cc?: string;
  start?: string; end?: string; years: number; quantity: number;
}

function required(value: string | undefined, label: string) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}을(를) 입력해 주세요.`);
  return value.trim();
}

function quantity(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("수량은 1 이상의 정수여야 합니다.");
  return value;
}

function positiveId(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("계약 번호를 확인해 주세요.");
  return value;
}

function daysAfter(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function timeValue(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value.getTime()) ||
      value.toISOString().slice(0, 10) !== date) throw new Error("날짜를 확인해 주세요.");
  return date;
}

const contractsSql = `
  SELECT c.id, c.status, c.route_type AS route, c.renewal_years AS years, c.representative_account AS account,
         t.id AS termId, t.term_no AS termNo, t.start_at AS start, t.end_at AS end, t.status AS termStatus,
         t.reminder_excluded AS excluded, t.sales_rep_id AS salesRepId, v.name AS vendor, s.name AS product, p.name AS customer,
         pr.name AS recipient, co.name AS contactName, co.email AS "to", sr.name AS salesName, sr.email AS cc,
         COALESCE((SELECT SUM(l.quantity) FROM License l WHERE l.term_id = t.id), 0) AS quantity,
         COALESCE(lr.response, '미확인') AS response,
         lr.not_renew_reason_code AS reasonCode, lr.not_renew_reason AS reasonText, lr.memo AS memo,
         lr.channel AS channel, lr.agreed_start_at AS agreedStart, lr.agreed_end_at AS agreedEnd,
         t.next_contact_at AS nextContact, c.source AS source, c.marketplace_contract_no AS marketplaceNo,
         t.purchase_price AS price,
         (SELECT MAX(acted_at) FROM StatusHistory h WHERE h.term_id = t.id AND h.action = '종료') AS closedAt
  FROM Contract c JOIN ContractTerm t ON t.id = (
    SELECT id FROM ContractTerm WHERE contract_id = c.id ORDER BY term_no DESC LIMIT 1
  )
  JOIN Solution s ON s.id = c.solution_id JOIN Vendor v ON v.id = s.vendor_id
  JOIN Party p ON p.id = c.end_customer_id JOIN Party pr ON pr.id = c.recipient_party_id
  LEFT JOIN Contact co ON co.id = c.to_contact_id LEFT JOIN SalesRep sr ON sr.id = t.sales_rep_id
  LEFT JOIN ResponseLog lr ON lr.id = (
    SELECT r.id FROM ResponseLog r WHERE r.term_id = t.id ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1
  )
`;

type ContractSummary = Omit<ContractInput, "start" | "account" | "salesName"> & {
  id: number; termId: number; termNo: number; start: string | null; end: string; termStatus: string; status: string;
  account: string | null; salesName: string | null; salesRepId: number | null; to: string | null;
  response: string; reasonCode: string | null; reasonText: string | null; memo: string | null;
  channel: string | null; agreedStart: string | null; agreedEnd: string | null; nextContact: string | null;
  route: string; excluded: number; closedAt: string | null; recipient: string;
};

/** N01: everything the administrator records for the current term. */
export interface ProgressInput {
  response: string;
  reasonCode?: string | null;
  reasonText?: string | null;
  memo?: string | null;
  nextContact?: string | null;
  salesRepId?: number | string | null;
  channel?: string | null;
  agreedStart?: string | null;
  agreedEnd?: string | null;
}

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

export class ContractStore {
  readonly db: Database;
  readonly notices: NoticeStore;
  constructor(db: Database, notices: NoticeStore) {
    this.db = db;
    this.notices = notices;
  }

  write<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private id(select: string, args: Value[], insert: string, insertArgs: Value[]) {
    const present = this.db.prepare(select).get(...args) as { id: number } | undefined;
    return present?.id ?? (this.db.prepare(`${insert} RETURNING id`).get(...insertArgs) as { id: number }).id;
  }

  list() {
    return this.db.prepare(`${contractsSql} ORDER BY c.status, t.end_at, c.id`).all() as ContractSummary[];
  }

  get(id: number) {
    const result = this.db.prepare(`${contractsSql} WHERE c.id = ?`).get(positiveId(id)) as ContractSummary | undefined;
    if (!result) throw new Error("계약을 찾을 수 없습니다.");
    return result;
  }

  detail(id: number) {
    const row = this.get(id);
    return {
      ...row,
      reviveUntil: row.closedAt ? daysAfter(row.closedAt.slice(0, 10), 30) : null,
      terms: this.db.prepare("SELECT * FROM ContractTerm WHERE contract_id = ? ORDER BY term_no DESC").all(id),
      licenses: this.db.prepare("SELECT * FROM License WHERE term_id = ? ORDER BY added_at, id").all(row.termId),
      history: this.db.prepare("SELECT * FROM StatusHistory WHERE contract_id = ? ORDER BY acted_at DESC, id DESC").all(id),
      responses: this.db.prepare(`
        SELECT r.*, t.term_no FROM ResponseLog r JOIN ContractTerm t ON t.id = r.term_id
        WHERE t.contract_id = ? ORDER BY r.recorded_at DESC, r.id DESC
      `).all(id),
      mail: this.db.prepare(`
        SELECT n.*, t.term_no FROM RenewalNotice n JOIN ContractTerm t ON t.id = n.term_id
        WHERE t.contract_id = ? ORDER BY t.term_no DESC, n.scheduled_date, n.id
      `).all(id),
    };
  }

  /** N04: 갱신 준비 자료 for one term (the latest when termId is omitted). Read-only. */
  preparation(id: number, termId?: number | null, today = getKstDate(new Date())) {
    const row = this.get(id);
    const prep = buildPreparation({
      contract: { years: row.years, account: row.account, to: row.to },
      terms: this.db.prepare(`
        SELECT t.*, sr.name AS sales_name FROM ContractTerm t LEFT JOIN SalesRep sr ON sr.id = t.sales_rep_id
        WHERE t.contract_id = ? ORDER BY t.term_no DESC
      `).all(row.id) as PrepTerm[],
      licenses: this.db.prepare(`
        SELECT l.* FROM License l JOIN ContractTerm t ON t.id = l.term_id WHERE t.contract_id = ? ORDER BY l.added_at, l.id
      `).all(row.id) as PrepLicense[],
      responses: this.db.prepare(`
        SELECT r.* FROM ResponseLog r JOIN ContractTerm t ON t.id = r.term_id
        WHERE t.contract_id = ? ORDER BY r.recorded_at DESC, r.id DESC
      `).all(row.id) as PrepResponse[],
      termId: termId == null ? null : positiveId(Number(termId)),
      today,
    });
    return { ...prep, contractId: row.id, customer: row.customer, vendor: row.vendor, product: row.product, today };
  }

  // N03: a marketplace row may have no start date; then the end date must be given.
  preview(start: string | null | undefined, years: number, end?: string) {
    if (!start && !end) throw new Error("시작일이나 종료일을 입력해 주세요.");
    const final = end ? timeValue(end) : calculateEndDate(timeValue(start!), years);
    if (start && final <= timeValue(start)) throw new Error("종료일은 시작일 뒤여야 합니다.");
    const holidays = this.db.prepare("SELECT holiday_date FROM Holiday").all() as { holiday_date: string }[];
    return { end: final, notices: calculateNoticeDates(final, new Set(holidays.map((row) => row.holiday_date))) };
  }

  private vendorProduct(vendorName: string, product: string) {
    const vendor = this.id("SELECT id FROM Vendor WHERE name = ? COLLATE NOCASE", [vendorName],
      "INSERT INTO Vendor(name) VALUES (?)", [vendorName]);
    const solution = this.id("SELECT id FROM Solution WHERE vendor_id = ? AND name = ? COLLATE NOCASE", [vendor, product],
      "INSERT INTO Solution(vendor_id, name) VALUES (?, ?)", [vendor, product]);
    return { vendor, solution };
  }

  private salesPerson(vendor: number, salesName: string, inputEmail?: string): number | null {
    const address = inputEmail?.trim();
    if (!address) {
      const previous = this.db.prepare(`
        SELECT sr.id FROM VendorSalesRep vr JOIN SalesRep sr ON sr.id = vr.sales_rep_id
        WHERE vr.vendor_id = ? AND sr.is_active = 1
          AND (sr.name = ? COLLATE NOCASE OR (? = '' AND vr.is_default = 1))
        ORDER BY vr.is_default DESC LIMIT 1
      `).get(vendor, salesName, salesName) as { id: number } | undefined;
      // N02 ④: an unknown sales rep may stay empty and is listed as missing information.
      if (!previous && !salesName) return null;
      if (!previous) throw new Error("영업담당자 이메일을 입력해 주세요.");
      return previous.id;
    }
    if (!isEmail(address)) throw new Error("영업담당자 이메일을 확인해 주세요.");
    const id = this.id("SELECT id FROM SalesRep WHERE email = ? COLLATE NOCASE AND is_active = 1", [address],
      "INSERT INTO SalesRep(name,email) VALUES (?,?)", [salesName || address, address]);
    this.db.prepare("INSERT OR IGNORE INTO VendorSalesRep(vendor_id,sales_rep_id) VALUES (?,?)").run(vendor, id);
    return id;
  }

  private contractFields(input: ContractInput) {
    const { vendor, solution } = this.vendorProduct(required(input.vendor, "벤더"), required(input.product, "제품"));
    // N02 ④: account, recipient e-mail and sales rep may be unknown for now.
    const account = text(input.account);
    const customer = required(input.customer, "고객사");
    const endCustomer = this.id("SELECT id FROM Party WHERE name = ? COLLATE NOCASE AND party_type = '고객사'", [customer],
      "INSERT INTO Party(name,party_type) VALUES (?,'고객사')", [customer]);
    const partner = input.partner?.trim();
    const direct = !partner || partner === OWN_COMPANY;
    const recipient = direct ? endCustomer :
      this.id("SELECT id FROM Party WHERE name = ? COLLATE NOCASE AND party_type = '파트너사'", [partner],
        "INSERT INTO Party(name,party_type) VALUES (?,'파트너사')", [partner]);
    const to = input.to?.trim();
    const contactName = input.contactName?.trim();
    let contact: number | null;
    if (to) {
      if (!isEmail(to)) throw new Error("수신 담당자 이메일을 확인해 주세요.");
      contact = this.id("SELECT id FROM Contact WHERE party_id = ? AND email = ? COLLATE NOCASE AND is_active = 1",
        [recipient, to], `INSERT INTO Contact(party_id,name,email,is_default)
          VALUES (?,?,?,NOT EXISTS (SELECT 1 FROM Contact WHERE party_id = ? AND is_default = 1))`,
        [recipient, contactName || to, to, recipient]);
    } else {
      const existing = this.db.prepare("SELECT id FROM Contact WHERE party_id = ? AND is_default = 1 AND is_active = 1")
        .get(recipient) as { id: number } | undefined;
      contact = existing?.id ?? null;
    }
    const sales = this.salesPerson(vendor, input.salesName?.trim() ?? "", input.cc);
    const route = direct ? "직접 계약" : "파트너사 경유";
    return { solution, account, recipient, contact, sales, endCustomer, route, years: quantity(input.years) };
  }

  // N01: the sales representative belongs to the term and is carried into the next term.
  private newTerm(id: number, termNo: number, start: string | null, end: string, amount: number, sales: number | null,
    batch: number | null = null, price: number | null = null) {
    const termId = (this.db.prepare(`
      INSERT INTO ContractTerm(contract_id,term_no,start_at,end_at,sales_rep_id,purchase_price) VALUES (?,?,?,?,?,?) RETURNING id
    `).get(id, termNo, start, end, sales, price) as { id: number }).id;
    this.db.prepare("INSERT INTO License(term_id,added_at,quantity,import_batch_id) VALUES (?,?,?,?)")
      .run(termId, start, quantity(amount), batch);
    this.notices.scheduleTermNotices(termId);
    return termId;
  }

  // N03: contracts entered on the form are 직접 등록; rows imported from the marketplace file are 마켓플레이스.
  private insertContract(input: ContractInput, batch: number | null,
    origin: { source: string; marketplaceNo: string | null; price: number | null } = { source: "직접 등록", marketplaceNo: null, price: null }) {
    const { end } = this.preview(text(input.start), input.years, input.end);
    const f = this.contractFields(input);
    const id = (this.db.prepare(`
      INSERT INTO Contract(solution_id,representative_account,recipient_party_id,to_contact_id,
        end_customer_id,route_type,renewal_years,source,marketplace_contract_no,import_batch_id) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id
    `).get(f.solution, f.account, f.recipient, f.contact, f.endCustomer, f.route, f.years, origin.source,
      origin.marketplaceNo, batch) as { id: number }).id;
    return { id, termId: this.newTerm(id, 1, text(input.start), end, input.quantity, f.sales, batch, origin.price) };
  }

  register(input: ContractInput) {
    return this.write(() => {
      const existing = this.importMatch(input);
      if (existing.sameTerm || existing.ambiguous) throw new Error("같은 제품·계정·만료일의 회차가 이미 있습니다.");
      return this.insertContract(input, null).id;
    });
  }

  edit(id: number, input: ContractInput) {
    return this.write(() => {
      const current = this.active(id);
      const { end } = this.preview(text(input.start), input.years, input.end);
      const f = this.contractFields(input);
      const match = this.importMatch(input);
      if (match.sameTerm && match.sameTerm.id !== current.termId) throw new Error("다른 계약에 같은 회차가 있습니다.");
      const invalid = this.db.prepare(`
        SELECT id FROM License WHERE term_id = ? AND is_additional = 1 AND (added_at < ? OR added_at >= ?)
      `).get(current.termId, text(input.start), end);
      if (invalid) throw new Error("추가 라이선스의 시작일은 회차 기간 안에 있어야 합니다.");
      this.db.prepare(`
        UPDATE Contract SET solution_id=?, representative_account=?, recipient_party_id=?, to_contact_id=?,
          end_customer_id=?, route_type=?, renewal_years=? WHERE id=?
      `).run(f.solution, f.account, f.recipient, f.contact, f.endCustomer, f.route, f.years, id);
      this.db.prepare("UPDATE ContractTerm SET start_at=?, end_at=?, sales_rep_id=? WHERE id=?")
        .run(text(input.start), end, f.sales, current.termId);
      this.db.prepare("UPDATE License SET added_at=?, quantity=? WHERE term_id=? AND is_additional=0")
        .run(text(input.start), quantity(input.quantity), current.termId);
      this.notices.scheduleTermNotices(current.termId);
      return id;
    });
  }

  private active(id: number) {
    const c = this.get(id);
    if (c.status !== "진행 중" || c.termStatus !== "진행 중") throw new Error("진행 중인 계약 회차를 선택해 주세요.");
    return c;
  }

  private insertAdditional(termId: number, start: string | null, end: string, date: string, amount: number, batch: number | null) {
    if ((start !== null && timeValue(date) < start) || timeValue(date) >= end) throw new Error("추가 날짜는 회차 기간 안이어야 합니다.");
    this.db.prepare("INSERT INTO License(term_id,is_additional,added_at,quantity,import_batch_id) VALUES (?,1,?,?,?)")
      .run(termId, date, quantity(amount), batch);
  }

  addLicense(id: number, date: string, amount: number) {
    return this.write(() => {
      const c = this.active(id);
      // P11: added seats inherit the current term and expiry.
      this.insertAdditional(c.termId, c.start, c.end, date, amount, null);
    });
  }

  /** Older call shape kept for the demo data: a free-text 미갱신 reason is stored as 기타. */
  recordResponse(id: number, response: string, channel: string, memo: string, dates: { start?: string; end?: string }, reason: string) {
    const c = this.get(id);
    this.recordProgress(id, {
      response, channel, memo, agreedStart: dates.start, agreedEnd: dates.end,
      reasonCode: response === "미갱신" ? "기타" : null, reasonText: reason,
      nextContact: c.nextContact, salesRepId: c.salesRepId,
    });
  }

  // N01: 응답, 사유, 메모, 다음 연락일, 담당 영업자를 회차에 기록한다.
  recordProgress(id: number, input: ProgressInput, now = new Date()) {
    this.write(() => {
      const c = this.active(id);
      const response = input?.response;
      if (!(responses as readonly string[]).includes(response)) throw new Error("응답을 선택해 주세요.");
      let reasonCode: string | null = null;
      let reasonText: string | null = null;
      if (response === "미갱신") {
        // N01: 미갱신이면 사유를 목록에서 고르고, 기타는 설명을 입력한다.
        reasonCode = text(input.reasonCode);
        if (!reasonCode || !(reasonCodes as readonly string[]).includes(reasonCode)) throw new Error("미갱신 사유를 선택해 주세요.");
        if (reasonCode === "기타") {
          reasonText = text(input.reasonText);
          if (!reasonText) throw new Error("기타 사유의 설명을 입력해 주세요.");
        }
      }
      const channel = text(input.channel);
      if (channel !== null && !["메일", "유선", "기타"].includes(channel)) throw new Error("전달 방식을 확인해 주세요.");
      const agreedStart = text(input.agreedStart) ? timeValue(text(input.agreedStart)!) : null;
      const agreedEnd = text(input.agreedEnd) ? timeValue(text(input.agreedEnd)!) : null;
      if (agreedStart && agreedEnd && agreedStart >= agreedEnd) throw new Error("협의한 종료일이 시작일보다 늦어야 합니다.");
      const nextContact = text(input.nextContact) ? timeValue(text(input.nextContact)!) : null;
      let salesRepId: number | null = null;
      if (input.salesRepId !== null && input.salesRepId !== undefined && input.salesRepId !== "") {
        salesRepId = Number(input.salesRepId);
        if (!Number.isSafeInteger(salesRepId) || !this.db.prepare("SELECT 1 FROM SalesRep WHERE id = ?").get(salesRepId)) {
          throw new Error("담당 영업자를 확인해 주세요.");
        }
      }
      const memo = text(input.memo);

      // N01: 응답, 사유, 메모가 바뀌면 새 줄을 쌓아 이전 내용과 변경 시각을 이력으로 남긴다.
      const entry = { response, reasonCode, reasonText, memo, channel, agreedStart, agreedEnd };
      const before = {
        response: c.response, reasonCode: c.reasonCode, reasonText: c.reasonText, memo: c.memo,
        channel: c.channel, agreedStart: c.agreedStart, agreedEnd: c.agreedEnd,
      };
      const changed = (Object.keys(entry) as Array<keyof typeof entry>).some((key) => entry[key] !== before[key]);
      if (changed) {
        this.db.prepare(`
          INSERT INTO ResponseLog(term_id,response,channel,relayed_by_id,agreed_start_at,agreed_end_at,
            not_renew_reason_code,not_renew_reason,memo,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?)
        `).run(c.termId, response, channel, salesRepId, agreedStart, agreedEnd, reasonCode, reasonText, memo,
          getKstTimestamp(now));
      }
      this.db.prepare("UPDATE ContractTerm SET next_contact_at=?, sales_rep_id=? WHERE id=?")
        .run(nextContact, salesRepId, c.termId);
      if (response !== "미확인") {
        // P01, P10: 갱신이나 미갱신이 기록되면 남은 D-15, D-10 일정은 취소한다.
        this.db.prepare(`
          UPDATE RenewalNotice SET send_status='취소', retry_at=NULL
          WHERE term_id=? AND notice_type IN ('D-15 리마인드','D-10 알림') AND send_status='예정'
        `).run(c.termId);
      }
    });
  }

  // N02: 오늘 처리할 일. 진행 중인 회차만 본다.
  todayTasks(today = getKstDate(new Date())) {
    const holidays = new Set((this.db.prepare("SELECT holiday_date FROM Holiday").all() as { holiday_date: string }[])
      .map((row) => row.holiday_date));
    const active = this.list().filter((c) => c.status === "진행 중" && c.termStatus === "진행 중");
    return buildTodayTasks(active, today, holidays);
  }

  salesReps() {
    return this.db.prepare("SELECT id, name, email FROM SalesRep WHERE is_active = 1 ORDER BY name, id").all();
  }

  excludeReminder(id: number) {
    this.write(() => {
      const c = this.active(id);
      const result = this.db.prepare("UPDATE RenewalNotice SET send_status='취소', retry_at=NULL WHERE term_id=? AND notice_type='D-15 리마인드' AND send_status='예정'")
        .run(c.termId);
      if (!result.changes) throw new Error("취소할 예정 리마인드가 없습니다.");
      this.db.prepare("UPDATE ContractTerm SET reminder_excluded=1 WHERE id=?").run(c.termId);
    });
  }

  private cancelTerm(termId: number) {
    this.db.prepare("UPDATE RenewalNotice SET send_status='취소', retry_at=NULL WHERE term_id=? AND send_status='예정'").run(termId);
  }

  private transition(c: ContractSummary, action: string, reason: string | null, now: string) {
    this.db.prepare("INSERT INTO StatusHistory(contract_id,term_id,action,reason,acted_at) VALUES (?,?,?,?,?)")
      .run(c.id, c.termId, action, reason, now);
  }

  renew(id: number, start: string, end: string, amount: number, ordered: boolean, issued: boolean) {
    return this.write(() => {
      const c = this.active(id);
      // P11, P13, P14: new term follows the confirmed vendor period and quantity.
      if (!ordered || !issued || c.response !== "갱신") throw new Error("갱신 응답, 발주 및 발급을 먼저 확인해 주세요.");
      return this.rollForward(c, start, end, amount, null);
    });
  }

  private rollForward(c: ContractSummary, start: string, end: string, amount: number, batch: number | null) {
    const next = this.preview(start, c.years, end);
    const now = getKstTimestamp(new Date());
    this.db.prepare("UPDATE ContractTerm SET status='갱신 완료' WHERE id=?").run(c.termId);
    this.cancelTerm(c.termId);
    const termId = this.newTerm(c.id, c.termNo + 1, start, next.end, amount, c.salesRepId, batch);
    if (batch === null) {
      this.db.prepare("INSERT INTO RenewalRecord(contract_id,term_id,next_term_id,ordered_at,issued_at,recorded_at) VALUES (?,?,?,?,?,?)")
        .run(c.id, c.termId, termId, now, now, now);
    }
    this.transition(c, "갱신 완료", batch === null ? null : "엑셀로 가져온 다음 회차", now);
    return c.id;
  }

  close(id: number, reason: string, confirmed: boolean) {
    this.write(() => {
      const c = this.active(id);
      if (!confirmed || c.response !== "미갱신") throw new Error("미갱신 응답과 종료 확인이 필요합니다.");
      this.transition(c, "종료", required(reason, "종료 사유"), getKstTimestamp(new Date()));
      this.db.prepare("UPDATE Contract SET status='종료' WHERE id=?").run(id);
      this.db.prepare("UPDATE ContractTerm SET status='미갱신 종료' WHERE id=?").run(c.termId);
      this.cancelTerm(c.termId);
    });
  }

  revive(id: number, reason: string, resume: boolean) {
    this.write(() => {
      const c = this.get(id);
      const now = new Date();
      if (c.status !== "종료" || !c.closedAt || getKstDate(now) > daysAfter(c.closedAt.slice(0, 10), 30)) {
        throw new Error("종료 처리 후 30일 이내의 계약만 되살릴 수 있습니다.");
      }
      // P16, P17: retain the previous response log and record the new renewal request.
      this.transition(c, "되살리기", required(reason, "되살리는 사유"), getKstTimestamp(now));
      this.db.prepare("UPDATE Contract SET status='진행 중' WHERE id=?").run(id);
      this.db.prepare("UPDATE ContractTerm SET status='진행 중' WHERE id=?").run(c.termId);
      this.db.prepare("INSERT INTO ResponseLog(term_id,response,memo,recorded_at) VALUES (?,'갱신',?,?)")
        .run(c.termId, reason, getKstTimestamp(now));
      if (resume) {
        this.db.prepare(`
          UPDATE RenewalNotice SET send_status='예정' WHERE term_id=? AND retry_of_id IS NULL
          AND send_status='취소' AND notice_type <> 'D-15 리마인드' AND sent_at IS NULL
        `).run(c.termId);
        this.notices.scheduleTermNotices(c.termId);
      }
    });
  }

  importMatch(input: ContractInput) {
    const end = this.preview(text(input.start), input.years, input.end).end;
    const rows = this.db.prepare(`
      SELECT c.id AS contractId, t.id, t.start_at AS start, t.end_at AS end, t.status,
             EXISTS (SELECT 1 FROM License l WHERE l.term_id=t.id AND l.added_at=?) AS sameStart
      FROM Contract c JOIN ContractTerm t ON t.contract_id=c.id JOIN Solution s ON s.id=c.solution_id
      JOIN Vendor v ON v.id=s.vendor_id
      WHERE v.name=? COLLATE NOCASE AND s.name=? COLLATE NOCASE AND c.representative_account=?
      ORDER BY t.end_at DESC, t.id DESC
    `).all(text(input.start), input.vendor?.trim() ?? "", input.product?.trim() ?? "", input.account?.trim() ?? "") as
      Array<{ contractId: number; id: number; start: string; end: string; status: string; sameStart: number }>;
    const exact = rows.filter((row) => row.end === end);
    return { end, sameTerm: exact.length === 1 ? exact[0] : undefined, candidates: rows, ambiguous: exact.length > 1 };
  }

  // ---- N03: 마켓플레이스 엑셀 가져오기 ----

  /** N03: the saved column mapping is reused the next time; columns no longer in the file are dropped. */
  importMapping(headers: string[]) {
    const saved = this.db.prepare("SELECT value FROM AppSetting WHERE key = 'import.mapping'").get() as { value: string } | undefined;
    let previous: Mapping = {};
    try { previous = saved ? JSON.parse(saved.value) : {}; } catch { previous = {}; }
    return { fields: importFields, mapping: suggestMapping(headers, previous) };
  }

  private existingTerms() {
    return this.db.prepare(`
      SELECT c.id AS contractId, t.id AS termId, t.term_no AS termNo,
             t.term_no = (SELECT MAX(term_no) FROM ContractTerm x WHERE x.contract_id = c.id) AS isLatest,
             c.source AS source, c.marketplace_contract_no AS marketplaceNo, c.status AS contractStatus, t.status AS termStatus,
             p.name AS customer, v.name AS vendor, s.name AS product,
             CASE WHEN c.route_type = '파트너사 경유' THEN pr.name END AS partner,
             c.representative_account AS account, t.start_at AS start, t.end_at AS "end",
             COALESCE((SELECT SUM(l.quantity) FROM License l WHERE l.term_id = t.id), 0) AS quantity,
             t.purchase_price AS price,
             COALESCE((SELECT r.response FROM ResponseLog r WHERE r.term_id = t.id ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1), '미확인') AS response
      FROM Contract c JOIN ContractTerm t ON t.contract_id = c.id
      JOIN Solution s ON s.id = c.solution_id JOIN Vendor v ON v.id = s.vendor_id
      JOIN Party p ON p.id = c.end_customer_id JOIN Party pr ON pr.id = c.recipient_party_id
      ORDER BY c.id, t.term_no
    `).all() as unknown as ExistingTerm[];
  }

  private classifySheet(sheet: SheetInput, mapping: Mapping, decisions: Record<string, Decision>) {
    if (!sheet || !Array.isArray(sheet.headers) || !Array.isArray(sheet.rows) || !sheet.rows.length) {
      throw new Error("가져올 엑셀 파일을 다시 선택해 주세요.");
    }
    const clean: Mapping = {};
    for (const field of importFields) {
      const header = mapping?.[field.key];
      if (typeof header === "string" && sheet.headers.includes(header)) clean[field.key] = header;
      else if (field.required) throw new Error(`'${field.label}'에 연결할 엑셀 열을 선택해 주세요.`);
    }
    const parsed = sheet.rows.map((row) => ({ rowNo: row.rowNo, ...parseRow(row.cells.map(String), sheet.headers, clean) }));
    return { mapping: clean, ...classifyRows(parsed, this.existingTerms(), decisions ?? {}) };
  }

  // N03: 저장하기 전에 결과를 보여준다. 데이터는 바꾸지 않고, 열 연결 설정만 저장한다.
  importPreview(sheet: SheetInput, mapping: Mapping, decisions: Record<string, Decision> = {}) {
    const result = this.classifySheet(sheet, mapping, decisions);
    this.db.prepare(`
      INSERT INTO AppSetting(key,value) VALUES ('import.mapping', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(result.mapping));
    return { rows: result.rows, missing: result.missing };
  }

  // N03: 가져오기는 한 트랜잭션으로 저장하고, 실패하면 전체를 되돌린다.
  importApply(sheet: SheetInput, mapping: Mapping, decisions: Record<string, Decision> = {}) {
    return this.write(() => {
      const { rows } = this.classifySheet(sheet, mapping, decisions);
      const plan = planImport(rows, decisions ?? {});
      const counts = { created: 0, updated: 0, linked: 0, next: 0 };
      if (!plan.length) return { applied: 0, ...counts };
      const batch = (this.db.prepare("INSERT INTO ImportBatch(file_name,row_count,uploaded_at) VALUES (?,?,?) RETURNING id")
        .get(String(sheet.fileName || "엑셀"), plan.length, getKstTimestamp(new Date())) as { id: number }).id;
      for (const step of plan) {
        const data = step.row.data!;
        if (step.action === "new") {
          const { termId } = this.insertContract({
            vendor: data.vendor, product: data.product, customer: data.customer, partner: data.partner ?? undefined,
            account: data.account ?? undefined, start: data.start ?? undefined, end: data.end, years: 1, quantity: data.quantity,
          }, batch, { source: "마켓플레이스", marketplaceNo: data.marketplaceNo, price: data.price });
          if (data.response && data.response !== "미확인") this.importResponse(termId, data.response);
          counts.created += 1;
        } else if (step.action === "next") {
          this.importNextTerm(step.contractId!, data, batch);
          counts.next += 1;
        } else {
          const before = this.get(step.contractId!);
          this.linkMarketplace(step.contractId!, data);
          this.applyImportFields(step.contractId!, data, step.fields);
          if (before.source === "마켓플레이스") counts.updated += 1;
          else counts.linked += 1;
        }
      }
      return { applied: plan.length, ...counts };
    });
  }

  // N03: 직접 등록한 계약을 마켓플레이스 계약에 연결한다. 응답과 메모는 그대로 둔다.
  private linkMarketplace(contractId: number, data: ImportRecord) {
    const current = this.db.prepare("SELECT marketplace_contract_no AS no FROM Contract WHERE id = ?").get(contractId) as { no: string | null };
    if (data.marketplaceNo && current.no && current.no !== data.marketplaceNo) throw new Error("이미 다른 마켓플레이스 계약 번호가 있는 계약입니다.");
    this.db.prepare("UPDATE Contract SET source = '마켓플레이스', marketplace_contract_no = COALESCE(marketplace_contract_no, ?) WHERE id = ?")
      .run(data.marketplaceNo, contractId);
  }

  /** N01, N03: a 갱신 여부 from the file is one more history row; the latest memo and channel are carried over. */
  private importResponse(termId: number, response: string) {
    const last = this.db.prepare(`
      SELECT * FROM ResponseLog WHERE term_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1
    `).get(termId) as Record<string, Value> | undefined;
    const keepReason = response === "미갱신" && last?.response === "미갱신";
    this.db.prepare(`
      INSERT INTO ResponseLog(term_id,response,channel,relayed_by_id,agreed_start_at,agreed_end_at,
        not_renew_reason_code,not_renew_reason,memo,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(termId, response, last?.channel ?? null, last?.relayed_by_id ?? null, last?.agreed_start_at ?? null,
      last?.agreed_end_at ?? null, keepReason ? last?.not_renew_reason_code ?? null : null,
      keepReason ? last?.not_renew_reason ?? null : null, last?.memo ?? null, getKstTimestamp(new Date()));
    if (response !== "미확인") {
      // P01, P10: 갱신이나 미갱신이 기록되면 남은 D-15, D-10 일정은 취소한다.
      this.db.prepare(`
        UPDATE RenewalNotice SET send_status='취소', retry_at=NULL
        WHERE term_id=? AND notice_type IN ('D-15 리마인드','D-10 알림') AND send_status='예정'
      `).run(termId);
    }
  }

  // N03: 값이 다르면 자동으로 덮어쓰지 않는다. 관리자가 고른 항목(fields)만 새 값으로 바꾼다.
  private applyImportFields(contractId: number, data: ImportRecord, fields: FieldKey[]) {
    if (!fields.length) return;
    const c = this.active(contractId);
    const has = (field: FieldKey) => fields.includes(field);
    const row = this.db.prepare("SELECT recipient_party_id AS recipient, to_contact_id AS contact FROM Contract WHERE id = ?")
      .get(contractId) as { recipient: number; contact: number | null };
    if (has("vendor") || has("product")) {
      const { solution } = this.vendorProduct(has("vendor") ? data.vendor : c.vendor, has("product") ? data.product : c.product);
      this.db.prepare("UPDATE Contract SET solution_id = ? WHERE id = ?").run(solution, contractId);
    }
    if (has("customer") || has("partner")) {
      const customer = has("customer") ? data.customer : c.customer;
      const endCustomer = this.id("SELECT id FROM Party WHERE name = ? COLLATE NOCASE AND party_type = '고객사'", [customer],
        "INSERT INTO Party(name,party_type) VALUES (?,'고객사')", [customer]);
      const partner = has("partner") ? data.partner : c.route === "파트너사 경유" ? c.recipient : null;
      const recipient = partner ? this.id("SELECT id FROM Party WHERE name = ? COLLATE NOCASE AND party_type = '파트너사'", [partner],
        "INSERT INTO Party(name,party_type) VALUES (?,'파트너사')", [partner]) : endCustomer;
      // P05: the recipient contact must belong to the recipient party; otherwise use its default contact.
      const contact = recipient === row.recipient ? row.contact : (this.db.prepare(
        "SELECT id FROM Contact WHERE party_id = ? AND is_default = 1 AND is_active = 1",
      ).get(recipient) as { id: number } | undefined)?.id ?? null;
      this.db.prepare("UPDATE Contract SET end_customer_id=?, recipient_party_id=?, to_contact_id=?, route_type=? WHERE id=?")
        .run(endCustomer, recipient, contact, partner ? "파트너사 경유" : "직접 계약", contractId);
    }
    if (has("account")) this.db.prepare("UPDATE Contract SET representative_account = ? WHERE id = ?").run(data.account, contractId);
    if (has("start") || has("end")) {
      const start = has("start") ? data.start : c.start;
      const end = has("end") ? data.end : c.end;
      if (start && start >= end) throw new Error("시작일은 종료일보다 앞이어야 합니다.");
      const outside = this.db.prepare(`
        SELECT id FROM License WHERE term_id = ? AND is_additional = 1 AND ((? IS NOT NULL AND added_at < ?) OR added_at >= ?)
      `).get(c.termId, start, start, end);
      if (outside) throw new Error("추가 라이선스의 시작일은 회차 기간 안에 있어야 합니다.");
      this.db.prepare("UPDATE ContractTerm SET start_at = ?, end_at = ? WHERE id = ?").run(start, end, c.termId);
      this.db.prepare("UPDATE License SET added_at = ? WHERE term_id = ? AND is_additional = 0").run(start, c.termId);
      // 업무 규칙: 종료일이 바뀌면 아직 처리하지 않은 일정만 다시 계산한다.
      if (end !== c.end) this.notices.scheduleTermNotices(c.termId);
    }
    if (has("quantity")) {
      const added = (this.db.prepare("SELECT COALESCE(SUM(quantity),0) AS n FROM License WHERE term_id = ? AND is_additional = 1")
        .get(c.termId) as { n: number }).n;
      if (data.quantity - added < 1) throw new Error(`수량 ${data.quantity}은(는) 추가 라이선스 ${added}개보다 많아야 합니다.`);
      this.db.prepare("UPDATE License SET quantity = ? WHERE term_id = ? AND is_additional = 0").run(data.quantity - added, c.termId);
    }
    if (has("price")) this.db.prepare("UPDATE ContractTerm SET purchase_price = ? WHERE id = ?").run(data.price, c.termId);
    if (has("response") && data.response) this.importResponse(c.termId, data.response);
  }

  // N03: the marketplace already shows the next term; the current term is recorded as renewed.
  private importNextTerm(contractId: number, data: ImportRecord, batch: number) {
    const c = this.active(contractId);
    if (c.response !== "갱신") this.importResponse(c.termId, "갱신");
    this.linkMarketplace(contractId, data);
    this.rollForward(this.get(contractId), data.start ?? c.end, data.end, data.quantity, batch);
    const next = this.get(contractId);
    this.db.prepare("UPDATE ContractTerm SET purchase_price = ? WHERE id = ?").run(data.price, next.termId);
    if (data.response && data.response !== "미확인") this.importResponse(next.termId, data.response);
  }

  // ---- N05: 월간 보고와 내보내기 ----

  monthlyReport(month: string) {
    const from = `${validMonth(month)}-01`;
    const terms = this.db.prepare(`
      SELECT c.id AS contractId, t.id AS termId, t.term_no AS termNo, p.name AS customer, v.name AS vendor, s.name AS product,
             t.end_at AS "end", t.status AS termStatus, sr.name AS salesName,
             COALESCE(lr.response, '미확인') AS response, lr.not_renew_reason_code AS reasonCode,
             lr.not_renew_reason AS reasonText, lr.memo AS memo
      FROM ContractTerm t JOIN Contract c ON c.id = t.contract_id
      JOIN Solution s ON s.id = c.solution_id JOIN Vendor v ON v.id = s.vendor_id JOIN Party p ON p.id = c.end_customer_id
      LEFT JOIN SalesRep sr ON sr.id = t.sales_rep_id
      LEFT JOIN ResponseLog lr ON lr.id = (
        SELECT r.id FROM ResponseLog r WHERE r.term_id = t.id ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1
      )
      WHERE t.end_at >= ? AND t.end_at < date(?, '+1 month')
      ORDER BY t.end_at, p.name, t.id
    `).all(from, from) as unknown as ReportTerm[];
    return summarizeMonth(month, terms);
  }

  /** N05: every contract, term, license and response row, for moving the data to the marketplace later. */
  exportData() {
    const all = (sql: string) => this.db.prepare(sql).all() as Record<string, Value>[];
    const latest = `(SELECT r.id FROM ResponseLog r WHERE r.term_id = t.id ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1)`;
    return {
      contracts: all(`
        SELECT c.id AS contractId, c.source, c.marketplace_contract_no AS marketplaceNo, c.status, c.route_type AS route,
               v.name AS vendor, s.name AS product, p.name AS customer,
               CASE WHEN c.route_type = '파트너사 경유' THEN pr.name END AS partner,
               c.representative_account AS account, co.name AS contactName, co.email AS contactEmail, c.renewal_years AS years
        FROM Contract c JOIN Solution s ON s.id = c.solution_id JOIN Vendor v ON v.id = s.vendor_id
        JOIN Party p ON p.id = c.end_customer_id JOIN Party pr ON pr.id = c.recipient_party_id
        LEFT JOIN Contact co ON co.id = c.to_contact_id ORDER BY c.id`),
      terms: all(`
        SELECT t.contract_id AS contractId, t.id AS termId, t.term_no AS termNo, p.name AS customer, s.name AS product,
               t.start_at AS start, t.end_at AS "end", t.status, t.purchase_price AS price,
               COALESCE((SELECT SUM(l.quantity) FROM License l WHERE l.term_id = t.id), 0) AS quantity,
               sr.name AS salesName, sr.email AS salesEmail, t.next_contact_at AS nextContact,
               COALESCE(lr.response, '미확인') AS response, lr.not_renew_reason_code AS reasonCode,
               lr.not_renew_reason AS reasonText, lr.memo AS memo
        FROM ContractTerm t JOIN Contract c ON c.id = t.contract_id JOIN Solution s ON s.id = c.solution_id
        JOIN Party p ON p.id = c.end_customer_id LEFT JOIN SalesRep sr ON sr.id = t.sales_rep_id
        LEFT JOIN ResponseLog lr ON lr.id = ${latest}
        ORDER BY t.contract_id, t.term_no`),
      licenses: all(`
        SELECT t.contract_id AS contractId, l.term_id AS termId, t.term_no AS termNo, l.id AS licenseId,
               CASE WHEN l.is_additional = 1 THEN '추가' ELSE '최초' END AS kind, l.added_at AS addedAt, l.quantity
        FROM License l JOIN ContractTerm t ON t.id = l.term_id ORDER BY t.contract_id, t.term_no, l.id`),
      responses: all(`
        SELECT t.contract_id AS contractId, r.term_id AS termId, t.term_no AS termNo, r.recorded_at AS recordedAt,
               r.response, r.not_renew_reason_code AS reasonCode, r.not_renew_reason AS reasonText, r.memo,
               r.channel, r.agreed_start_at AS agreedStart, r.agreed_end_at AS agreedEnd
        FROM ResponseLog r JOIN ContractTerm t ON t.id = r.term_id ORDER BY t.contract_id, t.term_no, r.recorded_at, r.id`),
    };
  }

  holidays() {
    return this.db.prepare("SELECT * FROM Holiday ORDER BY holiday_date").all();
  }

  changeHoliday(date: string, name: string | null, type?: string) {
    this.write(() => {
      timeValue(date);
      // P08: update unclaimed scheduled dates when the local calendar changes.
      if (name === null) this.db.prepare("DELETE FROM Holiday WHERE holiday_date=?").run(date);
      else this.db.prepare(`
        INSERT INTO Holiday(holiday_date,name,holiday_type) VALUES (?,?,?)
        ON CONFLICT(holiday_date) DO UPDATE SET name=excluded.name, holiday_type=excluded.holiday_type
      `).run(date, required(name, "휴일명"), type ?? "공휴일");
      const active = this.db.prepare("SELECT id FROM ContractTerm WHERE status='진행 중'").all() as { id: number }[];
      for (const term of active) this.notices.scheduleTermNotices(term.id);
    });
  }

  alerts() {
    return this.db.prepare(`
      SELECT a.*, s.name AS product, p.name AS customer FROM AdminAlert a
      LEFT JOIN Contract c ON c.id=a.contract_id LEFT JOIN Solution s ON s.id=c.solution_id
      LEFT JOIN Party p ON p.id=c.end_customer_id ORDER BY a.resolved_at IS NULL DESC,a.created_at DESC,a.id DESC
    `).all();
  }

  resolveAlert(id: number) {
    this.db.prepare("UPDATE AdminAlert SET resolved_at=? WHERE id=? AND resolved_at IS NULL")
      .run(getKstTimestamp(new Date()), positiveId(id));
  }

  mailHistory() {
    return this.db.prepare(`
      SELECT n.*, t.contract_id, t.term_no, s.name AS product, p.name AS customer,
        COALESCE((SELECT response FROM ResponseLog WHERE term_id=t.id ORDER BY recorded_at DESC,id DESC LIMIT 1),'미확인') AS response
      FROM RenewalNotice n JOIN ContractTerm t ON t.id=n.term_id JOIN Contract c ON c.id=t.contract_id
      JOIN Solution s ON s.id=c.solution_id JOIN Party p ON p.id=c.end_customer_id
      ORDER BY n.scheduled_date DESC,n.id DESC
    `).all();
  }

  catalog() {
    return this.db.prepare(`
      SELECT v.name AS vendor, s.name AS product, sr.name AS salesName, sr.email AS email
      FROM Vendor v JOIN Solution s ON s.vendor_id=v.id
      LEFT JOIN VendorSalesRep vr ON vr.vendor_id=v.id AND vr.is_default=1
      LEFT JOIN SalesRep sr ON sr.id=vr.sales_rep_id
      ORDER BY v.name,s.name
    `).all();
  }

  saveCatalog(vendorName: string, productName: string, salesName: string, email: string) {
    this.write(() => {
      const { vendor } = this.vendorProduct(required(vendorName, "벤더"), required(productName, "제품"));
      const sales = this.salesPerson(vendor, required(salesName, "영업담당자"), required(email, "영업담당자 이메일"));
      this.db.prepare("UPDATE VendorSalesRep SET is_default=0 WHERE vendor_id=?").run(vendor);
      this.db.prepare("UPDATE VendorSalesRep SET is_default=1 WHERE vendor_id=? AND sales_rep_id=?").run(vendor, sales);
    });
  }
}
