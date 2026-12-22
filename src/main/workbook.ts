import ExcelJS from "exceljs";
import { basename } from "node:path";
import { stat } from "node:fs/promises";

function cellText(cell: ExcelJS.Cell) {
  const raw = cell.value;
  const value = raw && typeof raw === "object" && "result" in raw ? (raw as { result: unknown }).result : raw;
  // Dates are given as YYYY-MM-DD so the mapping step does not depend on the cell's display format.
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return String(value);
  return cell.text.trim();
}

// N03: read the first worksheet as plain text. The first non-empty row holds the column names,
// whatever they are; the administrator connects them to program fields on the import screen.
export async function readSheet(path: string) {
  if ((await stat(path)).size > 12_000_000) throw new Error("엑셀 파일은 12MB 이하여야 합니다.");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("엑셀 시트를 찾을 수 없습니다.");
  let headerRow = 0;
  sheet.eachRow((row, rowNo) => {
    if (!headerRow && row.values && (row.values as unknown[]).some((value) => value !== null && value !== undefined && String(value).trim())) {
      headerRow = rowNo;
    }
  });
  if (!headerRow) throw new Error("엑셀 시트가 비어 있습니다.");
  const width = sheet.getRow(headerRow).cellCount;
  const headers: string[] = [];
  for (let col = 1; col <= width; col += 1) {
    const name = sheet.getRow(headerRow).getCell(col).text.trim().replace(/\s+/g, " ") || `${col}번째 열`;
    let unique = name;
    for (let n = 2; headers.includes(unique); n += 1) unique = `${name} (${n})`;
    headers.push(unique);
  }
  const rows: { rowNo: number; cells: string[] }[] = [];
  sheet.eachRow((row, rowNo) => {
    if (rowNo <= headerRow) return;
    const cells = headers.map((_, index) => cellText(row.getCell(index + 1)));
    if (cells.some(Boolean)) rows.push({ rowNo, cells });
  });
  if (!rows.length) throw new Error("가져올 행이 없습니다.");
  return { fileName: basename(path), headers, rows };
}

type Rows = Record<string, string | number | null>[];

// N05: column titles of the export. The ID columns keep the links between sheets.
const exportSheets: Array<[string, "contracts" | "terms" | "licenses" | "responses", Array<[string, string]>]> = [
  ["계약", "contracts", [["contractId", "계약 ID"], ["source", "출처"], ["marketplaceNo", "마켓플레이스 계약 번호"], ["status", "계약 상태"],
    ["route", "계약 경로"], ["vendor", "벤더"], ["product", "제품"], ["customer", "고객명"], ["partner", "파트너사"],
    ["account", "대표 계정"], ["contactName", "수신 담당자"], ["contactEmail", "수신 이메일"], ["years", "갱신 주기(년)"]]],
  ["회차", "terms", [["contractId", "계약 ID"], ["termId", "회차 ID"], ["termNo", "회차"], ["customer", "고객명"], ["product", "제품"],
    ["start", "시작일"], ["end", "종료일"], ["status", "회차 상태"], ["quantity", "라이선스 수량"], ["price", "이전 구매가"],
    ["salesName", "담당 영업자"], ["salesEmail", "영업자 이메일"], ["nextContact", "다음 연락일"], ["response", "현재 응답"],
    ["reasonCode", "미갱신 사유"], ["reasonText", "기타 사유 설명"], ["memo", "메모"]]],
  ["라이선스", "licenses", [["contractId", "계약 ID"], ["termId", "회차 ID"], ["termNo", "회차"], ["licenseId", "라이선스 ID"],
    ["kind", "구분"], ["addedAt", "시작일"], ["quantity", "수량"]]],
  ["응답 이력", "responses", [["contractId", "계약 ID"], ["termId", "회차 ID"], ["termNo", "회차"], ["recordedAt", "기록 시각(KST)"],
    ["response", "응답"], ["reasonCode", "미갱신 사유"], ["reasonText", "기타 사유 설명"], ["memo", "메모"], ["channel", "전달 방식"],
    ["agreedStart", "협의 시작일"], ["agreedEnd", "협의 종료일"]]],
];

/** N05: 계약, 회차, 라이선스, 응답, 사유, 메모 전체를 엑셀로 내보낸다. */
export async function writeExport(path: string, data: Record<"contracts" | "terms" | "licenses" | "responses", Rows>) {
  const workbook = new ExcelJS.Workbook();
  for (const [title, key, columns] of exportSheets) {
    const sheet = workbook.addWorksheet(title);
    sheet.columns = columns.map(([field, header]) => ({ header, key: field, width: Math.max(12, header.length * 2 + 4) }));
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    for (const row of data[key]) sheet.addRow(Object.fromEntries(columns.map(([field]) => [field, row[field] ?? ""])));
  }
  await workbook.xlsx.writeFile(path);
}
