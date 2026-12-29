import 'reflect-metadata';
import {
  Body, CanActivate, Controller, Delete, ExecutionContext, Get, Inject, Injectable, Module,
  NotFoundException, Param, Patch, Post, Query, Req, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';

/** Demo API for two companies. With `leaky` on it has deliberate isolation bugs. */
const LEAKY = 'LEAKY';

interface Row { id: string; tenant: string; title: string }
type Authed = { headers: Record<string, string>; tenant: string };

const seed = () => ({
  invoices: [
    { id: 'inv_a1', tenant: 'acme', title: 'Acme invoice' },
    { id: 'inv_b1', tenant: 'globex', title: 'Globex invoice' },
  ] as Row[],
  projects: [
    { id: 'prj_a1', tenant: 'acme', title: 'Acme project' },
    { id: 'prj_b1', tenant: 'globex', title: 'Globex project' },
  ] as Row[],
  tasks: [
    { id: 'tsk_a1', tenant: 'acme', title: 'Acme task', projectId: 'prj_a1' },
    { id: 'tsk_b1', tenant: 'globex', title: 'Globex task', projectId: 'prj_b1' },
  ] as (Row & { projectId: string })[],
});

@Injectable()
class Store {
  data = seed();
  tokens = new Map([['Bearer token-a', 'acme'], ['Bearer token-b', 'globex']]);

  create(tenant: string, prefix: string, title = 'Untitled'): Row {
    return { id: `${prefix}_${randomUUID().slice(0, 8)}`, tenant, title };
  }

  own<T extends Row>(rows: T[], tenant: string, id: string): T {
    const row = rows.find((r) => r.id === id && r.tenant === tenant);
    if (!row) throw new NotFoundException();
    return row;
  }
}

@Injectable()
class TenantGuard implements CanActivate {
  constructor(@Inject(Store) private store: Store) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Authed>();
    const tenant = this.store.tokens.get(request.headers.authorization);
    if (!tenant) throw new UnauthorizedException();
    request.tenant = tenant;
    return true;
  }
}

@Controller('health')
class HealthController {
  @Get()
  health() {
    return { status: 'up' };
  }
}

@Controller('companies')
class CompaniesController {
  constructor(@Inject(Store) private store: Store) {}

  @Post()
  signUp(@Body() body: { name: string }) {
    const token = randomUUID();
    this.store.tokens.set(`Bearer ${token}`, body.name);
    return { name: body.name, token };
  }
}

@Controller('invoices')
@UseGuards(TenantGuard)
class InvoicesController {
  constructor(@Inject(Store) private store: Store, @Inject(LEAKY) private leaky: boolean) {}

  private find(tenant: string, id: string): Row {
    if (!this.leaky) return this.store.own(this.store.data.invoices, tenant, id);
    // Bug: looks the invoice up by id only.
    const row = this.store.data.invoices.find((r) => r.id === id);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Get()
  list(@Req() req: Authed) {
    return this.store.data.invoices.filter((r) => r.tenant === req.tenant);
  }

  @Post()
  add(@Req() req: Authed, @Body() body: { title?: string }) {
    const row = this.store.create(req.tenant, 'inv', body?.title);
    this.store.data.invoices.push(row);
    return row;
  }

  @Get(':id')
  get(@Req() req: Authed, @Param('id') id: string) {
    return this.find(req.tenant, id);
  }

  @Patch(':id')
  update(@Req() req: Authed, @Param('id') id: string, @Body() body: { title?: string }) {
    const row = this.find(req.tenant, id);
    if (body?.title) row.title = body.title;
    return row;
  }

  @Delete(':id')
  remove(@Req() req: Authed, @Param('id') id: string) {
    const row = this.find(req.tenant, id);
    this.store.data.invoices = this.store.data.invoices.filter((r) => r !== row);
    return { deleted: true };
  }
}

@Controller('projects')
@UseGuards(TenantGuard)
class ProjectsController {
  constructor(@Inject(Store) private store: Store, @Inject(LEAKY) private leaky: boolean) {}

  @Get()
  list(@Req() req: Authed) {
    return { data: this.store.data.projects.filter((r) => r.tenant === req.tenant) };
  }

  @Post()
  add(@Req() req: Authed, @Body() body: { title?: string }) {
    const row = this.store.create(req.tenant, 'prj', body?.title);
    this.store.data.projects.push(row);
    return row;
  }

  @Post(':projectId/tasks')
  addTask(@Req() req: Authed, @Param('projectId') projectId: string, @Body() body: { title?: string }) {
    // Bug when leaky: anyone can add a task to any project.
    if (!this.leaky) this.store.own(this.store.data.projects, req.tenant, projectId);
    const row = { ...this.store.create(req.tenant, 'tsk', body?.title), projectId };
    this.store.data.tasks.push(row);
    return row;
  }

  @Get(':id')
  get(@Req() req: Authed, @Param('id') id: string) {
    return this.store.own(this.store.data.projects, req.tenant, id);
  }

  @Patch(':id')
  update(@Req() req: Authed, @Param('id') id: string, @Body() body: { title?: string }) {
    const row = this.store.own(this.store.data.projects, req.tenant, id);
    if (body?.title) row.title = body.title;
    return row;
  }

  @Get(':projectId/tasks')
  tasks(@Req() req: Authed, @Param('projectId') projectId: string) {
    this.store.own(this.store.data.projects, req.tenant, projectId);
    return this.store.data.tasks.filter((t) => t.projectId === projectId);
  }
}

@Controller('reports')
@UseGuards(TenantGuard)
class ReportsController {
  constructor(@Inject(Store) private store: Store, @Inject(LEAKY) private leaky: boolean) {}

  @Get('search')
  search(@Req() req: Authed, @Query('q') q = '') {
    return this.store.data.invoices.filter(
      // Bug when leaky: the tenant filter is missing.
      (r) => (this.leaky || r.tenant === req.tenant) && r.title.includes(q),
    );
  }
}

export async function startDemo(leaky: boolean, port = 0) {
  @Module({
    controllers: [HealthController, CompaniesController, InvoicesController, ProjectsController, ReportsController],
    providers: [Store, TenantGuard, { provide: LEAKY, useValue: leaky }],
  })
  class DemoModule {}

  const app = await NestFactory.create(DemoModule, { logger: false });
  SwaggerModule.setup('api', app, () => SwaggerModule.createDocument(app, new DocumentBuilder().build()));
  await app.listen(port, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  return { app, url: `http://127.0.0.1:${address.port}` };
}
