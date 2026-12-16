import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import configuration from './config/configuration';
import { validateEnv } from './config/env.schema';
import { PrismaModule } from './common/database/prisma.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';
import { StructuredLoggerService } from './common/logging/structured-logger.service';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { HealthModule } from './health/health.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { CompanySettingsModule } from './modules/company-settings/company-settings.module';
import { CustomersModule } from './modules/customers/customers.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { FinanceModule } from './modules/finance/finance.module';
import { FinishedGoodsModule } from './modules/finished-goods/finished-goods.module';
import { HrModule } from './modules/hr/hr.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { MachinesModule } from './modules/machines/machines.module';
import { MaterialsModule } from './modules/materials/materials.module';
import { MeasurementUnitsModule } from './modules/measurement-units/measurement-units.module';
import { OrdersModule } from './modules/orders/orders.module';
import { ProductionModule } from './modules/production/production.module';
import { ProductsModule } from './modules/products/products.module';
import { QualityModule } from './modules/quality/quality.module';
import { ReportsModule } from './modules/reports/reports.module';
import { RolesPermissionsModule } from './modules/roles-permissions/roles-permissions.module';
import { StockLocationsModule } from './modules/stock-locations/stock-locations.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate: validateEnv,
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 120,
      },
    ]),
    PrismaModule,
    AuditModule,
    CompanySettingsModule,
    HealthModule,
    AuthModule,
    UsersModule,
    RolesPermissionsModule,
    DepartmentsModule,
    CustomersModule,
    SuppliersModule,
    ProductsModule,
    MaterialsModule,
    MachinesModule,
    MeasurementUnitsModule,
    StockLocationsModule,
    OrdersModule,
    InventoryModule,
    ProductionModule,
    QualityModule,
    FinishedGoodsModule,
    DispatchModule,
    FinanceModule,
    HrModule,
    ReportsModule,
    DashboardModule,
    AssistantModule,
  ],
  providers: [
    StructuredLoggerService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
