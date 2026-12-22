import { calculateEndDate } from "../shared/renewal-dates.ts";

// N03: program fields the administrator connects to the columns of the marketplace Excel file.
// Column names are never fixed in code; `guess` only pre-fills the mapping screen the first time.
/** Our own company's name as it appears in the partner column. A row with this partner is a direct contract. */
export const OWN_COMPANY = "자사";

export const importFields = [
  { key: "customer", label: "고객명", required: true, guess: ["고객사명", "고객사", "고객명"] },
  { key: "vendor", label: "벤더", required: true, guess: ["벤더", "벤더명"] },
  { key: "product", label: "제품", required: true, guess: ["제품명", "제품", "솔루션"] },
  { key: "end", label: "종료일", required: true, guess: ["만료일", "종료일", "갱신일"] },
  { key: "quantity", label: "수량", required: true, guess: ["수량"] },
  { key: "partner", label: "파트너사", required: false, guess: ["파트너사명", "파트너사"] },
  { key: "price", label: "이전 구매가", required: false, guess: ["이전구매가", "이전구매가격", "이전구매금액"] },
  { key: "response", label: "갱신 여부", required: false, guess: ["갱신여부"] },
  { key: "start", label: "시작일", required: false, guess: ["시작일"] },
  { key: "account", label: "대표 계정", required: false, guess: ["대표계정", "계정"] },
  { key: "marketplaceNo", label: "마켓플레이스 계약 번호", required: false, guess: ["계약번호", "마켓플레이스계약번호"] },
] as const;

export type FieldKey = typeof importFields[number]["key"];
export type Mapping = Partial<Record<FieldKey, string>>;

// N03: 갱신여부 values from the marketplace file (2026-12-22 user decision).
const responseValues: Record<string, string> = { "갱신완료": "갱신", "미갱신": "미갱신", "갱신도래": "미확인" };

export interface ImportRecord {
  customer: string; vendor: string; product: string; end: string; quantity: number;
  partner: string | null; price: number | null; response: string | null;
  start: string | null; account: string | null; marketplaceNo: string | null;
}

/** One term already in the database, flattened for comparison. */
export interface ExistingTerm {
  contractId: number; termId: number; termNo: number; isLatest: number;
  source: string; marketplaceNo: string | null; contractStatus: string; termStatus: string;
  customer: string; vendor: string; product: string; partner: string | null; account: string | null;
  start: string | null; end: string; quantity: number; price: number | null; response: string;
}

export interface Decision {
  action?: "new" | "skip" | "link" | "next";
  contractId?: number;
  fields?: string[];
}

export interface Diff { field: FieldKey; label: string; before: string; after: string }

export interface Candidate {
  contractId: number; termId: number; customer: string; vendor: string; product: string; end: string;
  source: string; fullMatch: boolean; canNext: boolean;
}

export interface PreviewRow {
  rowNo: number;
  status: "신규" | "변경 없음" | "변경" | "중복 의심" | "오류";
  data: ImportRecord | null;
  errors: string[];
  notes: string[];
  contractId: number | null;
  candidates: Candidate[];
  diffs: Diff[];
  needsConfirm: boolean;
}

const squash = (value: string) => value.replace(/\s+/g, "");
export const normalize = (value: string | null | undefined) =>
  (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Suggest a mapping: the saved one where its column still exists, otherwise a same-name column. */
export function suggestMapping(headers: string[], saved: Mapping = {}): Mapping {
  const result: Mapping = {};
  for (const field of importFields) {
    const previous = saved[field.key];
    if (previous && headers.includes(previous)) result[field.key] = previous;
    else {
      const hit = headers.find((header) => (field.guess as readonly string[]).some(
        (name) => squash(header).replace(/[()]/g, "").startsWith(name),
      ));
      if (hit) result[field.key] = hit;
    }
  }
  return result;
}

function validDate(year: number, month: number, day: number) {
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null;
  return value.toISOString().slice(0, 10);
}

/** Accepts 2026-01-01, 2026.1.1, 2026/01/01 (time ignored) and Excel serial numbers. */
export function parseDate(raw: string) {
  const value = raw.trim();
  const match = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?(?:[ T].*)?$/.exec(value);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  if (/^\d{5}(\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value));
    if (serial > 20_000 && serial < 80_000) {
      return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
    }
  }
  return null;
}

function parseNumber(raw: string) {
  const value = raw.replace(/[,\s원₩]/g, "");
  return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

/** N03: turn one Excel row into program values using the administrator's mapping. */
export function parseRow(cells: string[], headers: string[], mapping: Mapping) {
  const errors: string[] = [];
  const cell = (key: FieldKey) => {
    const header = mapping[key];
    const index = header ? headers.indexOf(header) : -1;
    return index >= 0 ? (cells[index] ?? "").trim() : "";
  };
  const label = (key: FieldKey) => importFields.find((field) => field.key === key)!.label;
  const textValue = (key: FieldKey) => {
    const value = cell(key).replace(/\s+/g, " ");
    if (!value && importFields.find((field) => field.key === key)!.required) errors.push(`${label(key)}이(가) 비어 있습니다.`);
    return value || null;
  };
  const customer = textValue("customer");
  const vendor = textValue("vendor");
  const product = textValue("product");

  const dateValue = (key: "start" | "end") => {
    const raw = cell(key);
    if (!raw) {
      if (key === "end") errors.push("종료일이 비어 있습니다.");
      return null;
    }
    const date = parseDate(raw);
    if (!date) errors.push(`${label(key)} '${raw}'을(를) 날짜로 읽을 수 없습니다.`);
    return date;
  };
  const end = dateValue("end");
  const start = dateValue("start");
  if (start && end && start >= end) errors.push("시작일이 종료일보다 앞이어야 합니다.");

  const rawQuantity = cell("quantity");
  const quantity = parseNumber(rawQuantity);
  if (!rawQuantity) errors.push("수량이 비어 있습니다.");
  else if (quantity === null || !Number.isSafeInteger(quantity) || quantity < 1) {
    errors.push(`수량 '${rawQuantity}'은(는) 1 이상의 정수여야 합니다.`);
  }

  // N03: 이전 구매가 0 means "not entered" in the marketplace file; it is not stored as 0원.
  const rawPrice = cell("price");
  let price: number | null = null;
  if (rawPrice) {
    const number = parseNumber(rawPrice);
    if (number === null || number < 0) errors.push(`이전 구매가 '${rawPrice}'을(를) 금액으로 읽을 수 없습니다.`);
    else if (!Number.isSafeInteger(number)) errors.push(`이전 구매가 '${rawPrice}'은(는) 원 단위 정수여야 합니다.`);
    else price = number === 0 ? null : number;
  }

  const rawResponse = cell("response");
  let response: string | null = null;
  if (rawResponse) {
    response = responseValues[squash(rawResponse)] ?? null;
    if (!response) errors.push(`갱신 여부 '${rawResponse}'은(는) 갱신완료, 갱신 도래, 미갱신 중 하나여야 합니다.`);
  }

  const partner = cell("partner") || null;
  const data: ImportRecord | null = errors.length ? null : {
    customer: customer!, vendor: vendor!, product: product!, end: end!, quantity: quantity!,
    // N03: our own company as partner means a direct contract, as in the existing registration form.
    partner: partner && partner !== OWN_COMPANY ? partner : null,
    price, response, start, account: cell("account") || null, marketplaceNo: cell("marketplaceNo") || null,
  };
  return { data, errors };
}

const keyFields = ["customer", "vendor", "product", "end"] as const;
const sameKey = (row: ImportRecord, term: ExistingTerm) =>
  keyFields.filter((key) => normalize(row[key]) === normalize(term[key])).length;

const fieldLabel = (key: FieldKey) => importFields.find((field) => field.key === key)!.label;
const shown = (value: string | number | null) => value === null || value === "" ? "비어 있음" :
  typeof value === "number" ? value.toLocaleString("ko-KR") : value;

/** N03: values that differ. An empty Excel cell means "no information", never "clear the value". */
export function diffFields(row: ImportRecord, term: ExistingTerm): Diff[] {
  const fields: FieldKey[] = ["customer", "vendor", "product", "end", "partner", "account", "start", "quantity", "price", "response"];
  const diffs: Diff[] = [];
  for (const field of fields) {
    const after = row[field as keyof ImportRecord] as string | number | null;
    if (after === null || after === "") continue;
    if (field === "partner" || field === "account" || field === "customer" || field === "vendor" || field === "product") {
      if (normalize(String(after)) === normalize(term[field])) continue;
    } else if (after === term[field as keyof ExistingTerm]) continue;
    diffs.push({ field, label: fieldLabel(field), before: String(shown(term[field as keyof ExistingTerm] as string | number | null)), after: String(shown(after)) });
  }
  return diffs;
}

function candidate(term: ExistingTerm, row: ImportRecord, fullMatch: boolean): Candidate {
  return {
    contractId: term.contractId, termId: term.termId, customer: term.customer, vendor: term.vendor,
    product: term.product, end: term.end, source: term.source, fullMatch,
    // N03: a later end date on the same contract may be the next term the marketplace already renewed.
    canNext: !fullMatch && term.contractStatus === "진행 중" && term.termStatus === "진행 중" && row.end > term.end &&
      normalize(row.customer) === normalize(term.customer) && normalize(row.vendor) === normalize(term.vendor) &&
      normalize(row.product) === normalize(term.product),
  };
}

/**
 * N03: classify rows into 신규, 변경 없음, 변경, 중복 의심, 오류. Nothing is written here.
 * - The same marketplace contract number is the same contract.
 * - Without a number, customer + vendor + product + end all equal is the same contract; a partial match
 *   (three of the four) is only 중복 의심 and is never merged automatically.
 * - A contract registered directly in the program is linked only after the administrator confirms.
 */
export function classifyRows(
  parsed: Array<{ rowNo: number; data: ImportRecord | null; errors: string[] }>,
  existing: ExistingTerm[],
  decisions: Record<string, Decision> = {},
) {
  const latest = existing.filter((term) => term.isLatest);
  const seen = new Map<string, number>();
  const matched = new Set<number>();
  const rows: PreviewRow[] = parsed.map(({ rowNo, data, errors }) => {
    const base: PreviewRow = { rowNo, status: "오류", data, errors, notes: [], contractId: null, candidates: [], diffs: [], needsConfirm: false };
    if (!data) return base;
    const decision = decisions[rowNo] ?? {};

    const sameContract = (term: ExistingTerm): PreviewRow => {
      matched.add(term.contractId);
      if (!term.isLatest) {
        // 업무 규칙: processed history is never changed, so a row equal to an older term changes nothing.
        return { ...base, status: "변경 없음", contractId: term.contractId, notes: [`${term.termNo}회차(지난 회차)와 같습니다.`] };
      }
      const diffs = diffFields(data, term);
      return { ...base, status: diffs.length ? "변경" : "변경 없음", contractId: term.contractId, diffs };
    };

    if (data.marketplaceNo) {
      const numbered = existing.filter((term) => term.marketplaceNo === data.marketplaceNo);
      if (numbered.length) {
        return sameContract(numbered.find((term) => term.end === data.end) ?? numbered.find((term) => term.isLatest) ?? numbered[0]);
      }
    }

    const usable = (term: ExistingTerm) => !data.marketplaceNo || !term.marketplaceNo;
    const full = existing.filter((term) => usable(term) && sameKey(data, term) === 4);
    const fullContracts = new Set(full.map((term) => term.contractId));
    const suspect = (list: Candidate[], notes: string[]): PreviewRow => {
      list.forEach((item) => matched.add(item.contractId));
      const row: PreviewRow = { ...base, status: "중복 의심", candidates: list, notes };
      const chosen = list.find((item) => item.contractId === decision.contractId);
      if (decision.action === "link" && chosen) {
        const term = existing.find((item) => item.termId === chosen.termId)!;
        row.contractId = chosen.contractId;
        row.diffs = diffFields(data, term);
      }
      return row;
    };

    if (fullContracts.size === 1) {
      const term = full[0];
      if (term.source === "마켓플레이스") return sameContract(term);
      if (!term.isLatest) return sameContract(term);
      return suspect([candidate(term, data, true)], ["직접 등록한 계약과 고객명·벤더·제품·종료일이 모두 같습니다. 연결할지 확인해 주세요."]);
    }
    if (fullContracts.size > 1) {
      return suspect(full.filter((term) => term.isLatest).map((term) => candidate(term, data, true)),
        ["네 항목이 모두 같은 계약이 여러 개 있습니다."]);
    }

    const partial = latest.filter((term) => usable(term) && sameKey(data, term) === 3);
    if (partial.length) {
      return suspect(partial.map((term) => candidate(term, data, false)),
        ["고객명·벤더·제품·종료일 중 일부만 같은 계약이 있습니다."]);
    }

    const key = keyFields.map((field) => normalize(data[field])).join("\u0001");
    const earlier = seen.get(key);
    if (earlier !== undefined) return suspect([], [`파일의 ${earlier}행과 같은 계약입니다.`]);
    seen.set(key, rowNo);

    const notes: string[] = [];
    let needsConfirm = false;
    if (data.start && calculateEndDate(data.start, 1) !== data.end) {
      // 업무 규칙: an end date that differs from start + 1 year is not rejected but confirmed by the administrator.
      notes.push(`종료일이 시작일 + 1년(${calculateEndDate(data.start, 1)})과 다릅니다. 확인 후 등록해 주세요.`);
      needsConfirm = true;
    }
    return { ...base, status: "신규", notes, needsConfirm };
  });

  // N03: existing contracts that the file does not mention are only listed, never deleted or closed.
  const missing = latest.filter((term) => term.contractStatus === "진행 중" && !matched.has(term.contractId))
    .map((term) => ({ contractId: term.contractId, customer: term.customer, vendor: term.vendor, product: term.product, end: term.end, source: term.source }));
  return { rows, missing };
}

/** N03: check that every row has a usable decision before anything is saved. */
export function planImport(rows: PreviewRow[], decisions: Record<string, Decision>) {
  const plan: Array<{ row: PreviewRow; action: "new" | "link" | "next"; contractId: number | null; fields: FieldKey[] }> = [];
  for (const row of rows) {
    const decision = decisions[row.rowNo] ?? {};
    if (row.status === "오류" || row.status === "변경 없음" || decision.action === "skip") continue;
    const fields = (decision.fields ?? []).filter((field) => row.diffs.some((diff) => diff.field === field)) as FieldKey[];
    if (row.status === "신규") {
      if (row.needsConfirm && decision.action !== "new") throw new Error(`${row.rowNo}행의 종료일을 확인하고 '등록'을 선택해 주세요.`);
      plan.push({ row, action: "new", contractId: null, fields: [] });
    } else if (row.status === "변경") {
      if (fields.length) plan.push({ row, action: "link", contractId: row.contractId, fields });
    } else {
      if (decision.action === "new") plan.push({ row, action: "new", contractId: null, fields: [] });
      else if (decision.action === "link" || decision.action === "next") {
        const chosen = row.candidates.find((item) => item.contractId === decision.contractId);
        if (!chosen || (decision.action === "next" && !chosen.canNext)) throw new Error(`${row.rowNo}행에서 연결할 계약을 다시 선택해 주세요.`);
        plan.push({ row, action: decision.action, contractId: chosen.contractId, fields: decision.action === "link" ? fields : [] });
      } else throw new Error(`중복 의심 ${row.rowNo}행의 처리 방법을 선택해 주세요.`);
    }
  }
  return plan;
}
