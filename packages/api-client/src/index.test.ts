import { describe, expect, it, vi } from "vitest";

import type { CreateTripInput } from "@biketrips/domain";
import { ApiClientError, BikeTripsApiClient } from "./index.js";

describe("BikeTripsApiClient", () => {
  it("serializes trip filters and normalizes trailing slashes in the base URL", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse([{ id: "trip-1" }]));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test/",
      fetcher,
    });

    await client.listTrips({
      city: "moscow",
      difficulty: "medium",
      dateFrom: "2099-08-01",
      dateTo: "2099-08-31",
    });

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.example.test/trips?city=moscow&difficulty=medium&dateFrom=2099-08-01&dateTo=2099-08-31",
      expect.objectContaining({
        method: "GET",
        headers: expect.any(Headers),
      })
    );
    expect((fetcher.mock.calls[0]?.[1]?.headers as Headers).get("Accept")).toBe("application/json");
  });

  it("loads the trip feed anonymously or with the session token", async () => {
    const fetcher = vi.fn().mockImplementation(async () => jsonResponse([]));
    const anonymous = new BikeTripsApiClient({ baseUrl: "https://api.example.test", fetcher });
    const signedIn = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });

    await anonymous.listTripFeed({ city: "moscow" });
    await signedIn.listTripFeed({ city: "moscow" });

    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.example.test/trips/feed?city=moscow");
    expect((fetcher.mock.calls[0]?.[1]?.headers as Headers).get("Authorization")).toBeNull();
    expect((fetcher.mock.calls[1]?.[1]?.headers as Headers).get("Authorization")).toBe(
      "Bearer secret-token",
    );
  });

  it("adds JSON and auth headers for authenticated requests", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({ id: "trip-1" }));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });
    const input = createTripInput();

    await client.createTrip(input);

    const init = fetcher.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.example.test/trips",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
      })
    );
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Authorization")).toBe("Bearer secret-token");
  });

  it("throws before authenticated requests when no token is available", async () => {
    const fetcher = vi.fn();
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      fetcher,
    });

    await expect(client.publishTrip("trip-1")).rejects.toThrow(
      "BikeTrips API request requires an auth token"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses backend validation messages when requests fail", async () => {
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      fetcher: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: ["title is required", "city is required"] }), {
          status: 400,
          statusText: "Bad Request",
        })
      ),
    });

    await expect(client.getTrip("trip-1")).rejects.toThrow(
      "BikeTrips API request failed: title is required; city is required"
    );
  });

  it("exposes the HTTP status so a missing trip is not confused with an outage", async () => {
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      fetcher: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "Trip not found" }), {
          status: 404,
          statusText: "Not Found",
        })
      ),
    });

    const error = await client.getTrip("missing-trip").then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ status: 404 });
  });

  it("sends multipart create requests without forcing JSON content type", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({ id: "trip-1" }));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });
    const routeFile = new File(["<gpx></gpx>"], "route.gpx", {
      type: "application/gpx+xml",
    });
    const coverImageFile = new File(["cover"], "cover.webp", {
      type: "image/webp",
    });
    const input = createTripInput();

    await client.createTripWithRouteFile(input, routeFile, coverImageFile);

    const init = fetcher.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    const body = init.body as FormData;
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.example.test/trips/with-route-file",
      expect.objectContaining({ method: "POST" })
    );
    expect(headers.get("Content-Type")).toBeNull();
    expect(headers.get("Authorization")).toBe("Bearer secret-token");
    expect(JSON.parse(String(body.get("payload")))).toEqual(input);
    expect(body.get("routeGpxFile")).toBe(routeFile);
    expect(body.get("coverImageFile")).toBe(coverImageFile);
  });

  it("sends multipart update requests with removeRouteFile flag", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({ id: "trip-1" }));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });

    await client.updateTripWithRouteFile("trip 1", { title: "Updated" } as never, {
      removeRouteFile: true,
    });

    const init = fetcher.mock.calls[0]?.[1] as RequestInit;
    const body = init.body as FormData;
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.example.test/trips/trip%201/with-route-file",
      expect.objectContaining({ method: "PATCH" })
    );
    expect(JSON.parse(String(body.get("payload")))).toEqual({ title: "Updated" });
    expect(body.get("removeRouteFile")).toBe("true");
  });

  it("targets participation endpoints with encoded identifiers", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(() => Promise.resolve(jsonResponse({ id: "participant-1" })));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });

    await client.joinTrip("trip 1");
    await client.getParticipation("trip 1");
    await client.cancelParticipation("trip 1");
    await client.updateParticipantStatus("trip 1", "participant 1", "confirmed");

    expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
      "https://api.example.test/trips/trip%201/participants",
      "https://api.example.test/trips/trip%201/participation",
      "https://api.example.test/trips/trip%201/participants/me",
      "https://api.example.test/trips/trip%201/participants/participant%201",
    ]);
  });

  it("loads organizer profiles anonymously and edits only the caller's own profile", async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ id: "organizer-1" })));
    const client = new BikeTripsApiClient({
      baseUrl: "https://api.example.test",
      authToken: "secret-token",
      fetcher,
    });

    await client.getOrganizerProfile("organizer 1");
    await client.getMyOrganizerProfile();
    await client.updateMyOrganizerProfile({ bio: "Gravel on weekends" });

    const calls = fetcher.mock.calls as Array<[string, RequestInit]>;
    const authorizations = calls.map(([, init]) => new Headers(init.headers).get("Authorization"));
    expect(calls.map(([url]) => url)).toEqual([
      "https://api.example.test/organizers/organizer%201",
      "https://api.example.test/organizers/me",
      "https://api.example.test/organizers/me",
    ]);
    expect(authorizations).toEqual([null, "Bearer secret-token", "Bearer secret-token"]);
    expect(calls[2]?.[1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ bio: "Gravel on weekends" }) });
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function createTripInput(): CreateTripInput {
  return {
    title: "Forest route",
    description: "A ride through forest roads",
    startAt: "2099-08-16T08:00:00.000Z",
    startLocationName: "Park",
    distanceKm: 42,
    difficulty: "medium",
    asphaltPercent: 70,
    unpavedPercent: 30,
    organizerId: "organizer-1",
    cityId: "city-1",
  };
}
