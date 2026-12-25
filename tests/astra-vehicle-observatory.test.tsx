import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import VehicleObservatory from "../components/pages/VehicleObservatory";
import de from "../services/locales/de-stats";
import en from "../services/locales/en-stats";
import fr from "../services/locales/fr-stats";
import it_ from "../services/locales/it-stats";

vi.mock("@/services/i18n", () => ({
  useTranslation: () => ({
    locale: "it",
    t: (key: string, params?: Record<string, string | number>) =>
      Object.entries(params ?? {}).reduce(
        (text, [name, value]) => text.replace(`{${name}}`, String(value)),
        (it_ as Record<string, string>)[key] ?? key,
      ),
  }),
}));

const metrics = (total: number) => ({ total, electric: 0, fuelMix: [] });

vi.mock("@/services/astraVehicleStatsService", () => ({
  ASTRA_SOURCE_LINK: "https://www.astra.admin.ch/",
  fetchAstraVehicleStats: async () => ({
    source: "firestore",
    data: {
      lastUpdated: "2026-09-28T00:00:00.000Z",
      weekly: {
        latest: { period: "2026-W39", byCanton: { TI: metrics(13834) } },
        history: [
          { period: "2026-W38", ticinoTotal: 13414 },
          { period: "2026-W39", ticinoTotal: 13834 },
        ],
      },
      monthly: {
        latest: {
          period: "2026-09",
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
}));

describe("vehicle observatory year-to-date wording", () => {
  it("shows the weekly report total as year to date and the week as a difference", async () => {
    render(<VehicleObservatory />);
    fireEvent.click(
      screen.getByRole("tab", { name: it_["stats.vehicleSectionFrontaliere"] }),
    );

    expect(
      await screen.findByText(
        "da inizio anno (alla settimana 39) · +420 sulla settimana precedente",
      ),
    ).toBeTruthy();
    expect(screen.getByText("(+420)")).toBeTruthy();
    expect(screen.getByText("da inizio anno (aggiornamento 2026-09)")).toBeTruthy();
    expect(screen.queryByText(/Nuove · (settimana|mese)/)).toBeNull();
  });

  it("carries the same placeholders in the four languages", () => {
    const placeholders: Array<[string, string]> = [
      ["stats.vehicleNewDetail", "{period}"],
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
