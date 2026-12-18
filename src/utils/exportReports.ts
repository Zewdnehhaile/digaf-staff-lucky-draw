import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

export function exportRowsToExcel(sheetName: string, fileName: string, rows: Record<string, any>[]) {
  const safeRows = rows.length > 0 ? rows : [{ Message: "No records found" }];
  const ws = XLSX.utils.json_to_sheet(safeRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, `${fileName}.xlsx`);
}

export function exportRowsToPdf(params: {
  title: string;
  subtitle?: string;
  fileName: string;
  columns: string[];
  rows: (string | number)[][];
}) {
  const doc = new jsPDF({ orientation: params.columns.length > 6 ? "landscape" : "portrait" });
  doc.setFillColor(11, 19, 37);
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 26, "F");
  doc.setTextColor(245, 196, 81);
  doc.setFontSize(14);
  doc.text(`Digaf Staff Lucky Draw — ${params.title}`, 14, 12);
  doc.setTextColor(226, 232, 240);
  doc.setFontSize(9);
  doc.text(
    params.subtitle || `Generated ${new Date().toLocaleString()}`,
    14,
    20
  );

  autoTable(doc, {
    startY: 32,
    head: [params.columns],
    body: params.rows.length > 0 ? params.rows : [["No records", ...Array(Math.max(0, params.columns.length - 1)).fill("")]],
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [17, 29, 54], textColor: [245, 196, 81] },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`${params.fileName}.pdf`);
}
