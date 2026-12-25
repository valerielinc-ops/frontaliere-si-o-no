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
}));

vi.mock("@/services/astraVehicleStatsService", () => {
  const metrics = (total: number) => ({ total, electric: 0, fuelMix: [] });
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
