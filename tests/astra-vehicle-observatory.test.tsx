import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import VehicleObservatory from "../components/pages/VehicleObservatory";
import { loadTabTranslations } from "../services/i18n";
import de from "../services/locales/de-stats";
import en from "../services/locales/en-stats";
import fr from "../services/locales/fr-stats";
import it_ from "../services/locales/it-stats";

// The real translation function is used on purpose: the test has to prove that
// the component passes every parameter its texts ask for.

const source = vi.hoisted(() => ({
  periodEnd: "15.09.2026" as string | undefined,
  hybrid: 0,
  plugInHybrid: 0,
}));

vi.mock("@/services/astraVehicleStatsService", () => {
  const metrics = (total: number) => {
    const { hybrid, plugInHybrid } = source;
    return {
      total,
      electric: 0,
      hybrid,
      plugInHybrid,
      fuelMix: [
        { key: "plugInHybrid", count: plugInHybrid, share: 0 },
        { key: "hybrid", count: hybrid, share: 0 },
      ],
    };
  };
  return {
    ASTRA_SOURCE_LINK: "https://www.astra.admin.ch/",
    fetchAstraVehicleStats: async () => ({
      source: "firestore",
      data: {
        lastUpdated: "2026-09-28T00:00:00.000Z",
        datasets: { neuzu: { periodEnd: source.periodEnd } },
        weekly: {
          latest: { period: "2026-W39", byCanton: { TI: metrics(13834) } },
          history: [
            { period: "2026-W38", ticinoTotal: 13414 },
            { period: "2026-W39", ticinoTotal: 13834 },
          ],
        },
        monthly: {
          latest: {
            period: "2026-10",
            national: {
              stock: metrics(100),
              newRegistrations: metrics(10),
              usedImports: metrics(5),
            },
            byCanton: [
              {
                code: "TI",
                stock: metrics(100),
                newRegistrations: metrics(10),
                usedImports: metrics(5),
              },
            ],
          },
        },
      },
    }),
  };
});

const PLACEHOLDER = /\{\w+\}/;

async function openTicino() {
  const view = render(<VehicleObservatory />);
  await screen.findByText(it_["stats.vehicleSwitzerlandTitle"]);
  const switzerland = view.container.textContent ?? "";
  fireEvent.click(
    screen.getByRole("tab", { name: it_["stats.vehicleSectionFrontaliere"] }),
  );
  return { view, switzerland };
}

describe("vehicle observatory year-to-date wording", () => {
  beforeAll(async () => {
    await loadTabTranslations("stats");
  });
  afterEach(() => {
    cleanup();
    source.periodEnd = "15.09.2026";
    source.hybrid = 0;
    source.plugInHybrid = 0;
  });

  // Data saved before the split has every hybrid under `plugInHybrid`; files
  // that cannot separate them put every hybrid under `hybrid`.
  it.each(["hybrid", "plugInHybrid"] as const)(
    "does not call a mixed hybrid total plug-in (%s only)",
    async (key) => {
      source[key] = 7;
      const { view } = await openTicino();

      expect(
        screen.getAllByText(it_["stats.vehicleFuel.anyHybrid"]).length,
      ).toBeGreaterThan(0);
      expect(view.container.textContent).not.toContain(
        it_["stats.vehicleFuel.plugInHybrid"],
      );
    },
  );

  it("names the two kinds apart when the source separated them", async () => {
    source.hybrid = 7;
    source.plugInHybrid = 3;
    await openTicino();

    expect(
      screen.getAllByText(it_["stats.vehicleFuel.plugInHybrid"]).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(it_["stats.vehicleFuel.hybrid"]).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByText(it_["stats.vehicleFuel.anyHybrid"]),
    ).toBeNull();
  });

  it("fills every text parameter in both sections", async () => {
    const { view, switzerland } = await openTicino();

    expect(
      screen.getByText(
        "da inizio anno (alla settimana 39) · di cui 420 nell’ultima settimana",
      ),
    ).toBeTruthy();
    expect(screen.getByText("(+420)")).toBeTruthy();
    expect(screen.getByText(/^da inizio anno \(fino al 15\/0?9\/2026\)$/)).toBeTruthy();
    expect(switzerland).toMatch(/fino al 15\/0?9\/2026/);
    expect(switzerland).not.toMatch(PLACEHOLDER);
    expect(view.container.textContent).not.toMatch(PLACEHOLDER);
  });

  it("shows no date for the monthly flows when the period end is unknown", async () => {
    source.periodEnd = undefined;
    const { view } = await openTicino();

    expect(screen.getByText("da inizio anno")).toBeTruthy();
    expect(view.container.textContent).not.toContain("fino al");
    expect(view.container.textContent).not.toMatch(PLACEHOLDER);
  });

  it("carries the same placeholders in the four languages", () => {
    const placeholders: Array<[string, string]> = [
      ["stats.vehicleYtdThroughDate", "{date}"],
      ["stats.vehicleYtdThroughWeek", "{week}"],
      ["stats.vehicleWeekIncrease", "{count}"],
    ];
    for (const locale of [it_, en, de, fr] as Array<Record<string, string>>) {
      for (const [key, placeholder] of placeholders) {
        expect(locale[key]).toContain(placeholder);
      }
    }
  });
});
