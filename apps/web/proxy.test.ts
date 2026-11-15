import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "./proxy";

describe("proxy redirects", () => {
  it("moves an old city query URL to its city catalog and preserves other parameters", () => {
    const request = new NextRequest(
      "https://biketrips.ru/?city=moscow&scope=feed&trip=ride",
    );
    const response = proxy(request);

    expect(response.status).toBe(301);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://biketrips.ru/velopoezdki/moskva");
    expect(location.searchParams.get("city")).toBeNull();
    expect(location.searchParams.get("scope")).toBe("feed");
    expect(location.searchParams.get("trip")).toBe("ride");
    expect(location.hash).toBe("#rides");
  });

  it("keeps the www to apex permanent redirect", () => {
    const request = new NextRequest("https://biketrips.ru/velopoezdki/moskva?scope=feed", {
      headers: { host: "www.biketrips.ru" },
    });
    const response = proxy(request);

    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(
      "https://biketrips.ru/velopoezdki/moskva?scope=feed",
    );
  });
});
