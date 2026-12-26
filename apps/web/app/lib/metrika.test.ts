import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackGoal, updateMetrika } from "./metrika";

describe("BikeTrips Metrika", () => {
  const ym = vi.fn();
  const appendChild = vi.fn();
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("window", { ym });
    vi.stubGlobal("location", new URL("https://biketrips.ru/?utm_source=tg&token=private#secret"));
    vi.stubGlobal("document", {
      title: "BikeTrips",
      referrer: "https://example.org/invitations/secret",
      head: { appendChild },
      createElement: () => ({}),
      querySelector: () => null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });
  afterEach(() => {
    updateMetrika(false, "/");
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("does not inject the tag before consent, in development or on other hosts", () => {
    updateMetrika(false, "/");
    vi.stubEnv("NODE_ENV", "development");
    updateMetrika(true, "/");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("location", new URL("http://localhost:3000/"));
    updateMetrika(true, "/");
    trackGoal("filter_apply");
    expect(appendChild).not.toHaveBeenCalled();
    expect(ym).not.toHaveBeenCalled();
  });

  it("sends one hit per navigation and keeps only campaign parameters", () => {
    updateMetrika(true, "/");
    updateMetrika(true, "/");
    vi.stubGlobal("location", new URL("https://biketrips.ru/trips/ride"));
    updateMetrika(true, "/trips/ride");
    expect(appendChild).toHaveBeenCalledTimes(1);
    expect(ym.mock.calls).toEqual([
      [115846564, "init", expect.objectContaining({ defer: true, webvisor: true, clickmap: true })],
      [115846564, "hit", "https://biketrips.ru/?utm_source=tg", expect.objectContaining({ referer: "https://example.org" })],
      [115846564, "hit", "https://biketrips.ru/trips/ride", expect.objectContaining({ referer: "https://biketrips.ru/?utm_source=tg" })],
      [115846564, "reachGoal", "trip_view"],
    ]);
    expect(JSON.stringify(ym.mock.calls)).not.toMatch(/secret|private/);
  });

  it.each(["/profile", "/admin", "/auth/email", "/invitations/secret", "/clubs", "/trips/new", "/trips/id/edit"])(
    "stops when entering %s", (path) => {
      updateMetrika(true, "/");
      updateMetrika(true, path);
      trackGoal("trip_join");
      expect(ym).toHaveBeenLastCalledWith(115846564, "destruct");
    },
  );

  it("stops on withdrawal and ignores further goals", () => {
    updateMetrika(true, "/");
    updateMetrika(false, "/");
    trackGoal("city_select");
    expect(ym).toHaveBeenLastCalledWith(115846564, "destruct");
  });
});
