import { Global, Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";

import { AuditService } from "./audit.service.js";
import { RequestContextMiddleware } from "./request-context.middleware.js";

@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}
