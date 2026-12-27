const AppError = require("./AppError");
const ERROR_CODES = require("../constants/ErrorCodes");
const { zipBuffer, openZip } = require("./Zip");

// Reading and writing the sheets coordinators exchange with companies and the exam cell: CSV and Excel (.xlsx).

const MAX_ROWS = 5000;
const MAX_COLUMNS = 100;
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const unreadable = (message) => new AppError(message, 400, ERROR_CODES.UPLOAD_ERROR);

// ---------------------------------------------------------------- CSV

const csvRows = (text, delimiter) => {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    const endRow = () => {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
    };
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quoted) {
            if (char !== '"') cell += char;
            else if (text[i + 1] === '"') {
                cell += '"';
                i += 1;
            } else quoted = false;
        } else if (char === '"' && cell.trim() === "") {
            quoted = true;
            cell = "";
        } else if (char === delimiter) {
            row.push(cell);
            cell = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i += 1;
            endRow();
        } else cell += char;
    }
    if (cell || row.length) endRow();
    return rows;
};

const decodeText = (buffer) => {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    // Sheets saved by older versions of Excel aren't UTF-8.
    return text.includes("\uFFFD") ? buffer.toString("latin1") : text;
};

const readCsv = (buffer) => {
    const text = decodeText(buffer);
    if (text.includes("\u0000")) throw unreadable("Upload a CSV or Excel (.xlsx) file");
    // "sep=;" is Excel's own hint; otherwise the delimiter used most in the first line.
    const hint = /^sep=(.)\r?\n/i.exec(text);
    const body = hint ? text.slice(hint[0].length) : text;
    const firstLine = body.split(/\r?\n/).find((line) => line.trim()) || "";
    const delimiter = hint?.[1] || [",", ";", "\t"].map((mark) => [mark, firstLine.split(mark).length]).sort((a, b) => b[1] - a[1])[0][0];
    return csvRows(body, delimiter);
};

/** One CSV cell. A leading = + - @ would run as a formula in Excel, so such text gets an apostrophe. */
const csvCell = (value) => {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return String(value);
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d[\d\s.,]*$/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const toCsv = (rows) => Buffer.from(`\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`, "utf8");

// ---------------------------------------------------------------- Excel

const escapeXml = (value) =>
    String(value)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (value) =>
    String(value).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
        if (name[0] !== "#") return ENTITIES[name] ?? whole;
        const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });

const columnName = (index) => (index >= 26 ? columnName(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));
const columnIndex = (reference) => [...reference.replace(/[^A-Z]/gi, "").toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

const attribute = (tag, name) => {
    const match = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
    return match ? decodeXml(match[1] ?? match[2]) : null;
};

// Element names may carry a namespace prefix (<x:row>), depending on the program that wrote the file.
const elements = (xml, name) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}((?:\\s[^>]*?)?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g"))].map((match) => ({ tag: match[1] || "", body: match[2] || "" }));

const textOf = (xml) =>
    elements(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t")
        .map((item) => decodeXml(item.body))
        .join("");

const PERCENT_FORMATS = [9, 10];

const readXlsx = (buffer) => {
    let zip;
    try {
        zip = openZip(buffer);
        const file = (name) => zip.read(name)?.toString("utf8") || "";
        const sheet = elements(file("xl/workbook.xml"), "sheet").find((item) => !["hidden", "veryHidden"].includes(attribute(item.tag, "state")));
        const relation = elements(file("xl/_rels/workbook.xml.rels"), "Relationship").find((item) => sheet && attribute(item.tag, "Id") === attribute(sheet.tag, "id"));
        const target = relation ? attribute(relation.tag, "Target") : "worksheets/sheet1.xml";
        const xml = file(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
        if (!xml) throw new Error("No sheet");

        const strings = elements(file("xl/sharedStrings.xml"), "si").map((item) => textOf(item.body));
        const styles = file("xl/styles.xml");
        const formats = elements(/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(styles)?.[0] || "", "xf").map((item) => Number(attribute(item.tag, "numFmtId")));

        const rows = [];
        for (const { tag, body } of elements(xml, "row")) {
            const at = Number(attribute(tag, "r")) || rows.length + 1;
            if (at > MAX_ROWS + 1000) break;
            const row = [];
            for (const cell of elements(body, "c")) {
                const reference = attribute(cell.tag, "r");
                const column = reference ? columnIndex(reference) : row.length;
                if (column >= MAX_COLUMNS) continue;
                const type = attribute(cell.tag, "t");
                const value = decodeXml(elements(cell.body, "v")[0]?.body || "");
                let text;
                if (type === "s") text = strings[Number(value)] ?? "";
                else if (type === "inlineStr") text = textOf(cell.body);
                else if (type === "str") text = value;
                else if (type === "e") text = "";
                else if (type === "b") text = value === "1" ? "TRUE" : "FALSE";
                else if (value !== "" && Number.isFinite(Number(value))) {
                    // Excel stores 8.7 as 8.6999999999999993, and 91% as 0.91.
                    const percent = PERCENT_FORMATS.includes(formats[Number(attribute(cell.tag, "s"))]);
                    text = String(Number((Number(value) * (percent ? 100 : 1)).toPrecision(15)));
                } else text = value;
                row[column] = text;
            }
            rows[at - 1] = Array.from(row, (item) => item ?? "");
        }
        return Array.from(rows, (row) => row ?? []);
    } catch {
        throw unreadable("This Excel file couldn't be read. Save it as .xlsx or CSV and try again.");
    }
};

/** sheets: [{ name, rows, widths }]. Numbers stay numbers; the first row is bold. */
const toXlsx = (sheets) => {
    const names = [];
    sheets.forEach(({ name }, index) => {
        const base = String(name || `Sheet${index + 1}`).replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || `Sheet${index + 1}`;
        names.push(names.some((other) => other.toLowerCase() === base.toLowerCase()) ? `${base} ${index + 1}` : base);
    });
    const cellXml = (value, rowIndex, column) => {
        if (value === null || value === undefined || value === "") return "";
        const at = `r="${columnName(column)}${rowIndex + 1}"${rowIndex === 0 ? ' s="1"' : ""}`;
        if (typeof value === "number" && Number.isFinite(value)) return `<c ${at}><v>${value}</v></c>`;
        return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value).slice(0, 32000))}</t></is></c>`;
    };
    const sheetXml = ({ rows, widths = [] }) => {
        const count = Math.max(1, ...rows.map((row) => row.length));
        const size = (column) => widths[column] || Math.min(45, Math.max(10, ...rows.slice(0, 200).map((row) => String(row[column] ?? "").length + 2)));
        const columns = Array.from({ length: count }, (_, column) => `<col min="${column + 1}" max="${column + 1}" width="${size(column)}" customWidth="1"/>`).join("");
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${columns}</cols><sheetData>${rows
            .map((row, index) => `<row r="${index + 1}">${row.map((value, column) => cellXml(value, index, column)).join("")}</row>`)
            .join("")}</sheetData></worksheet>`;
    };
    const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const packageTypes = "http://schemas.openxmlformats.org/package/2006";
    const main = "application/vnd.openxmlformats-officedocument.spreadsheetml";
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    return zipBuffer([
        {
            name: "[Content_Types].xml",
            data: `${head}<Types xmlns="${packageTypes}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${main}.styles+xml"/>${sheets
                .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${main}.worksheet+xml"/>`)
                .join("")}</Types>`
        },
        { name: "_rels/.rels", data: `${head}<Relationships xmlns="${packageTypes}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
        {
            name: "xl/workbook.xml",
            data: `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${office}"><sheets>${names
                .map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
                .join("")}</sheets></workbook>`
        },
        {
            name: "xl/_rels/workbook.xml.rels",
            data: `${head}<Relationships xmlns="${packageTypes}/relationships">${sheets
                .map((_, index) => `<Relationship Id="rId${index + 1}" Type="${office}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
                .join("")}<Relationship Id="rId${sheets.length + 1}" Type="${office}/styles" Target="styles.xml"/></Relationships>`
        },
        {
            name: "xl/styles.xml",
            data: `${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
        },
        ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(sheet) }))
    ]);
};

// ---------------------------------------------------------------- Tables with headings

const headingKey = (value) => String(value ?? "").toLowerCase().replace(/%/g, "percent").replace(/[^a-z0-9]/g, "");

/**
 * An uploaded sheet as records. `columns` maps a field to its possible headings (a regular expression over the
 * heading in lower case, letters and digits only). The heading row is the first row, within the first ten,
 * that has one of the `anyOf` fields; blank rows are skipped. Returns { found: [fields], rows: [{ line, ...fields }] }.
 */
const readTable = (file, columns, { anyOf, maxRows = MAX_ROWS, what = "The file" }) => {
    const buffer = file?.buffer;
    if (!buffer?.length) throw unreadable("Choose a CSV or Excel (.xlsx) file");
    if (buffer[0] === 0xd0 && buffer[1] === 0xcf) throw unreadable("Old .xls files aren't supported. Save the sheet as .xlsx or CSV and try again.");
    const grid = (buffer[0] === 0x50 && buffer[1] === 0x4b ? readXlsx(buffer) : readCsv(buffer)).map((row) => row.slice(0, MAX_COLUMNS).map((cell) => String(cell ?? "").trim()));

    const headingsOf = (row) => {
        const map = {};
        row.forEach((cell, index) => {
            const key = headingKey(cell);
            const field = key && Object.keys(columns).find((name) => map[name] === undefined && columns[name].test(key));
            if (field) map[field] = index;
        });
        return map;
    };
    let start = -1;
    let map = {};
    for (let i = 0; i < Math.min(grid.length, 10) && start === -1; i += 1) {
        const candidate = headingsOf(grid[i]);
        if (anyOf.some((field) => candidate[field] !== undefined)) {
            start = i;
            map = candidate;
        }
    }
    if (start === -1) throw unreadable(`${what} needs a heading row with a "Roll number" or "Email" column`);

    const rows = [];
    for (let i = start + 1; i < grid.length; i += 1) {
        if (grid[i].every((cell) => !cell)) continue;
        if (rows.length >= maxRows) throw unreadable(`${what} can have up to ${maxRows} rows`);
        rows.push({ line: i + 1, ...Object.fromEntries(Object.entries(map).map(([field, index]) => [field, grid[i][index] || ""])) });
    }
    if (!rows.length) throw unreadable(`${what} has no rows under its headings`);
    return { found: Object.keys(map), rows };
};

module.exports = { toCsv, toXlsx, readCsv, readXlsx, readTable, XLSX_MIME };
