import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";

import { TripImportsService } from "./trip-imports.service.js";
import { isTripImportEnabled, readTripImportIntervalMs } from "./import-schedule.js";

@Injectable()
export class TripImportsScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(TripImportsService)
    private readonly tripImportsService: TripImportsService
  ) {}

  onApplicationBootstrap(): void {
    if (!isTripImportEnabled()) return;
    void this.run();
    this.timer = setInterval(() => void this.run(), 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.tripImportsService.runEnabledSources(readTripImportIntervalMs());
      await this.tripImportsService.reconcileClubImports();
      if (result.created + result.updated + result.cancelled + result.errors > 0) {
        console.info("[BikeTrips] Telegram import", result);
      }
    } catch (error) {
      console.error("[BikeTrips] Telegram import failed", error);
    } finally {
      this.running = false;
    }
  }
}
