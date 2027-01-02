import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import {
  aggregateRows,
  aggregateTsv,
  aggregateWeeklyXlsx,
  canReuseAggregate,
  isKnownPeriod,
  canonicalFuel,
  mergePeriods,
  normalizeCanton,
  SWISS_CANTON_CODES,
} from "../scripts/lib/astra-vehicle-stats-parser.mjs";
import {
  astraDate,
  astraWeekNumber,
  astraWeeklyIncrease,
} from "../services/astraVehiclePeriods";

describe("ASTRA vehicle statistics parser", () => {
  it("aggregates raw TSV rows by canton, fuel and CO2", () => {
    const raw = [
      "Treibstoff\tHybridcode\tCO2-WLTP\tErstinverkehrsetzung_Kanton\tDatenstand",
      "Elektrisch\t\t0\tTI\t01.09.2026",
      "Benzin / Elektrisch\t\t40\tZH\t01.09.2026",
      "Diesel\t\t120\tTI\t01.09.2026",
    ].join("\n");

    const result = aggregateTsv(raw, { dataset: "test" });

    expect(result.national.total).toBe(3);
    expect(result.national.electric).toBe(1);
    expect(result.national.hybrid).toBe(1);
    expect(result.national.plugInHybrid).toBe(0);
    expect(result.byCanton.TI.total).toBe(2);
    expect(result.byCanton.TI.diesel).toBe(1);
    expect(result.byCanton.ZH.hybrid).toBe(1);
    expect(result.dataAsOf).toBe("01.09.2026");
  });

  it("weights weekly report rows by Anzahl Fahrzeuge", () => {
    const result = aggregateRows(
      [
        "Anzahl Fahrzeuge",
        "Treibstoff",
        "Erstinverkehrsetzung_Woche",
        "Erstinverkehrsetzung_Jahr",
        "Erstinverkehrsetzung_Kanton",
      ],
      [
        ["12", "Benzin", "36", "2026", "TI"],
        ["3", "Elektrisch", "38", "2026", "ZH"],
      ],
      { dataset: "weekly" },
    );

    expect(result.national.total).toBe(15);
    expect(result.byCanton.TI.petrol).toBe(12);
    expect(result.byCanton.ZH.electric).toBe(3);
    expect(result.period).toBe("2026-W38");
  });

  it("keeps only the 26 Swiss cantons", () => {
    expect(SWISS_CANTON_CODES).toHaveLength(26);
    expect(normalizeCanton("TI")).toBe("TI");
    expect(normalizeCanton("LI")).toBeNull();
    expect(canonicalFuel("Diesel / Elektrisch")).toBe("hybrid");

    const result = aggregateRows(
      ["Kanton", "Treibstoff", "Anzahl Fahrzeuge"],
      [
        ["TI", "Elektrisch", "2"],
        ["ZH", "Benzin", "3"],
        ["LI", "Diesel", "50"],
        ["", "Diesel", "50"],
      ],
      { dataset: "best" },
    );
    expect(result.national.total).toBe(5);
    expect(Object.keys(result.byCanton)).toEqual(["TI", "ZH"]);
  });

  it("replaces a same-period history point and bounds history", () => {
    const history = mergePeriods(
      [
        { period: "2026-01", value: 1 },
        { period: "2026-02", value: 2 },
      ],
      { period: "2026-02", value: 3 },
      2,
    );
    expect(history).toEqual([
      { period: "2026-01", value: 1 },
      { period: "2026-02", value: 3 },
    ]);
  });
});

/** A NEUZU_W workbook whose `Data` tab is at any position, as ASTRA writes it. */
function weeklyWorkbook({
  rows,
  sharedStrings = "",
  sheets = ["Diagramme", "Data", "Plug-in"],
}: {
  rows: string;
  sharedStrings?: string;
  sheets?: string[];
}) {
  const zip = new AdmZip();
  const add = (name: string, xml: string) => zip.addFile(name, Buffer.from(xml));
  add("xl/sharedStrings.xml", `<sst>${sharedStrings}</sst>`);
  add(
    "xl/workbook.xml",
    `<workbook><sheets>${sheets.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
  );
  add(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`,
  );
  sheets.forEach((name, index) =>
    add(
      `xl/worksheets/sheet${index + 1}.xml`,
      name === "Data"
        ? `<worksheet><sheetData>${rows}</sheetData><rowBreaks count="0"/></worksheet>`
        : '<worksheet><sheetData><row r="1"><c r="A1"><v>190</v></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>',
    ),
  );
  return zip.toBuffer();
}

describe("ASTRA weekly workbook sheets", () => {
  const row = (number: number, values: Array<string | number>) =>
    `<row r="${number}">${values.map((value, index) => `<c r="${"ABCDE"[index]}${number}" t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`;
  const headers = [
    "Anzahl Fahrzeuge",
    "Erstinverkehrsetzung_Kanton",
    "Treibstoff",
    "Erstinverkehrsetzung_Jahr",
    "Erstinverkehrsetzung_Woche",
  ];
  const rows = [
    row(1, headers),
    '<row r="2"/>',
    row(3, [3, "TI", "Elektrisch", 2026, 52]),
    row(4, [2, "SG", "Benzin", 2026, 53]),
  ].join("");

  it.each([
    ["second", ["Diagramme", "Data", "Plug-in"]],
    ["last", ["Diagramme", "Marke", "Plug-in", "Data"]],
  ])("reads the Data tab when it is the %s one", async (_position, sheets) => {
    const result = await aggregateWeeklyXlsx(weeklyWorkbook({ rows, sheets }));
    expect(result.period).toBe("2026-W53");
    expect(result.national.total).toBe(5);
    expect(result.byCanton.TI.electric).toBe(3);
  });

  it("stops when the workbook has no Data tab", async () => {
    await expect(
      aggregateWeeklyXlsx(weeklyWorkbook({ rows, sheets: ["Diagramme"] })),
    ).rejects.toThrow(/missing "Data" sheet/);
  });

  it("stops when the Data columns are not the expected ones", async () => {
    const unknown = [row(1, ["Marke", "Typ"]), row(2, ["A", "B"])].join("");
    await expect(
      aggregateWeeklyXlsx(weeklyWorkbook({ rows: unknown })),
    ).rejects.toThrow(/not recognised: canton, fuel, weight, week, year/);
  });

  it("reads an unchanged workbook again when its week was not recognised", () => {
    expect(canReuseAggregate("weekly", { period: "2026-W53" })).toBe(true);
    expect(
      canReuseAggregate("weekly", { period: "unknown-Thu, 31 Dec 2026" }),
    ).toBe(false);
    expect(canReuseAggregate("weekly", { period: null })).toBe(false);
    expect(canReuseAggregate("weekly", null)).toBe(false);
    expect(canReuseAggregate("stock", { period: null })).toBe(true);
  });

  it("follows a sheet path written relative to the workbook or absolute", async () => {
    for (const target of [
      "/xl/worksheets/sheet2.xml",
      "../xl/worksheets/sheet2.xml",
    ]) {
      const zip = new AdmZip(weeklyWorkbook({ rows }));
      const relationships = "xl/_rels/workbook.xml.rels";
      zip.updateFile(
        relationships,
        Buffer.from(
          zip
            .readAsText(relationships)
            .replace('"worksheets/sheet2.xml"', `"${target}"`),
        ),
      );
      const aggregate = await aggregateWeeklyXlsx(zip.toBuffer());
      expect(aggregate.period).toBe("2026-W53");
    }
  });

  it("tells a dated period from a misread one", () => {
    expect(isKnownPeriod("2026-W53")).toBe(true);
    expect(isKnownPeriod("unknown-Fri, 01 Jan 2027 08:55:40 GMT")).toBe(false);
    expect(isKnownPeriod(null)).toBe(false);
  });
});

describe("ASTRA weekly workbook cells", () => {
  it("does not give a self-closed empty cell the value of the next one", async () => {
    const text = (ref: string, value: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const headers = [
      "Anzahl Fahrzeuge",
      "Erstinverkehrsetzung_Kanton",
      "Treibstoff",
      "CO2 WLTP",
      "El-Verbrauch",
      "Erstinverkehrsetzung_Jahr",
      "Erstinverkehrsetzung_Woche",
    ];
    const headerRow = headers
      .map((header, index) => text(`${"ABCDEFG"[index]}1`, header))
      .join("");
    // Row 2 is electric: no CO2, and the next cell is a shared-string
    // consumption value. Row 3 has a real CO2 figure.
    const rows = [
      `<row r="1">${headerRow}</row>`,
      `<row r="2"><c r="A2"><v>3</v></c>${text("B2", "TI")}${text("C2", "Elektrisch")}<c r="D2" s="109"/><c r="E2" t="s"><v>0</v></c><c r="F2"><v>2026</v></c><c r="G2"><v>53</v></c></row>`,
      `<row r="3"><c r="A3"><v>1</v></c>${text("B3", "TI")}${text("C3", "Benzin")}<c r="D3"><v>140</v></c><c r="E3" s="109"/></row>`,
    ].join("");
    const result = await aggregateWeeklyXlsx(
      weeklyWorkbook({ rows, sharedStrings: "<si><t>19,6</t></si>" }),
    );

    expect(result.byCanton.TI.total).toBe(4);
    expect(result.byCanton.TI.electric).toBe(3);
    expect(result.byCanton.TI.averageCo2).toBe(140);
  });
});

describe("ASTRA year-to-date totals", () => {
  const history = [
    { period: "2025-W52", ticinoTotal: 20000 },
    { period: "2026-W01", ticinoTotal: 300 },
    { period: "2026-W02", ticinoTotal: 650 },
    { period: "2026-W04", ticinoTotal: 1400 },
    { period: "2026-W05", ticinoTotal: 1390 },
  ];

  it("takes a week as the difference between consecutive reports", () => {
    expect(astraWeeklyIncrease(history, "2026-W02", "ticinoTotal")).toBe(350);
    expect(astraWeekNumber("2026-W02")).toBe(2);
  });

  it("takes week 1 as its own total", () => {
    expect(astraWeeklyIncrease(history, "2026-W01", "ticinoTotal")).toBe(300);
  });

  it("does not count a previous report without a total as zero", () => {
    for (const ticinoTotal of [0, -1]) {
      const points = [
        { period: "2026-W10", ticinoTotal },
        { period: "2026-W11", ticinoTotal: 5000 },
      ];
      expect(astraWeeklyIncrease(points, "2026-W11", "ticinoTotal")).toBeNull();
    }
  });

  it("reads only real ASTRA dates", () => {
    expect(astraDate("15.12.2026")?.toISOString()).toBe(
      "2026-12-15T00:00:00.000Z",
    );
    for (const value of ["31.02.2026", "2026-12", "", null, undefined]) {
      expect(astraDate(value)).toBeNull();
    }
  });

  it("gives no weekly value without the previous report of the same year", () => {
    expect(astraWeeklyIncrease(history, "2026-W04", "ticinoTotal")).toBeNull();
    expect(astraWeeklyIncrease(history, "2026-W06", "ticinoTotal")).toBeNull();
    expect(astraWeekNumber("2026-09")).toBeNull();
  });

  it("gives no weekly value when the total was revised down", () => {
    expect(astraWeeklyIncrease(history, "2026-W05", "ticinoTotal")).toBeNull();
  });
});

describe("ASTRA workbook text cells", () => {
  it("reads a header with a missing cell and strings split in several runs", async () => {
    const runs = (ref: string, ...parts: string[]) =>
      `<c r="${ref}" t="inlineStr"><is>${parts.map((part) => `<r><t>${part}</t></r>`).join("")}</is></c>`;
    // Column B has no <c> at all in the header row.
    const rows = [
      `<row r="1">${runs("A1", "Anzahl ", "Fahrzeuge")}${runs("C1", "Erstinverkehrsetzung_", "Kanton")}${runs("D1", "Treibstoff")}${runs("E1", "Erstinverkehrsetzung_Jahr")}${runs("F1", "Erstinverkehrsetzung_Woche")}</row>`,
      `<row r="2"><c r="A2"><v>2</v></c>${runs("C2", "T", "I")}<c r="D2" t="s"><v>0</v></c><c r="E2"><v>2026</v></c><c r="F2"><v>53</v></c></row>`,
    ].join("");
    const result = await aggregateWeeklyXlsx(
      weeklyWorkbook({
        rows,
        sharedStrings: "<si><r><t>Elek</t></r><r><t>trisch</t></r></si>",
      }),
    );

    expect(result.byCanton.TI.total).toBe(2);
    expect(result.byCanton.TI.electric).toBe(2);
  });
});

// Fuel and hybrid-code strings as they appear in the ASTRA files.
describe("ASTRA hybrid classification", () => {
  const headers = ["Kanton", "Treibstoff", "Hybridcode", "Anzahl Fahrzeuge"];

  it("keeps NOVC apart from OVC", () => {
    expect(canonicalFuel("Benzin / Elektrisch", "NOVC-HEV")).toBe("hybrid");
    expect(canonicalFuel("Benzin / Elektrisch", "OVC-HEV")).toBe("plugInHybrid");
    expect(canonicalFuel("Wasserstoff / Elektrisch", "NOVC-FCHV")).toBe("electric");
    expect(canonicalFuel("Elektrisch", "N/A")).toBe("electric");
  });

  const aggregate = (...rows: Array<[string, string, string]>) =>
    aggregateRows(
      headers,
      rows.map(([fuel, code, count]) => ["TI", fuel, code, count]),
    );

  it("takes plug-ins from the fuel name when the file names them", () => {
    const result = aggregate(
      ["Benzin / Elektrisch (Plug-in)", "N/A", "3"],
      ["Diesel / Elektrisch (Plug-in)", "OVC-HEV", "1"],
      ["Benzin / Elektrisch", "N/A", "5"],
      ["Diesel / Elektrisch", "NOVC-HEV", "2"],
    );

    for (const metrics of [result.national, result.byCanton.TI]) {
      expect(metrics.plugInHybrid).toBe(4);
      expect(metrics.hybrid).toBe(7);
      expect(metrics.plugInSource).toBe("name");
    }
  });

  // NEUZU, GEBR and BEST: no "Plug-in" in any name, only the code.
  it("counts OVC rows as plug-in although their name does not say so", () => {
    const result = aggregate(
      ["Benzin / Elektrisch", "OVC-HEV", "3"],
      ["Benzin / Elektrisch", "N/A", "5"],
      ["Benzin / Elektrisch", "NOVC-HEV", "2"],
    );

    for (const metrics of [result.national, result.byCanton.TI]) {
      expect(metrics.plugInHybrid).toBe(3);
      expect(metrics.hybrid).toBe(7);
      expect(metrics.total).toBe(10);
      expect(metrics.plugInSource).toBe("code");
    }
  });

  it("decides the marking on the whole file, not canton by canton", () => {
    const result = aggregateRows(headers, [
      ["TI", "Benzin / Elektrisch", "N/A", "5"],
      ["ZH", "Benzin / Elektrisch", "OVC-HEV", "1"],
    ]);

    expect(result.byCanton.TI.plugInHybrid).toBe(0);
    expect(result.byCanton.TI.plugInSource).toBe("code");
  });

  it("marks a file with neither plug-in name nor OVC code", () => {
    const result = aggregate(
      ["Benzin / Elektrisch", "N/A", "5"],
      ["Benzin / Elektrisch", "NOVC-HEV", "2"],
    );

    expect(result.national.hybrid).toBe(7);
    expect(result.national.plugInHybrid).toBe(0);
    expect(result.national.plugInSource).toBe("none");
  });
});
