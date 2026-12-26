/**
 * services/api/src/modules/staff/admin.routes.ts
 *
 * Fastify Staff Administration API Routes (Workstream 1A)
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01
 * Scope: ADM-001 (Business/Outlets), ADM-002 (Menu Categories & Base Items), ADM-005 (Staff & RBAC), ADM-009 (Approval Policies)
 *
 * Security:
 * - Handled under Fastify staff preHandler authentication.
 * - Every request resolves StaffPrincipal and executes inside withStaffTenantTransaction.
 * - Role-based authorization enforced via assertAuthorized before any domain mutation.
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import {
  getBusinessOperation,
  updateBusinessOperation,
  listOutletsOperation,
  getOutletOperation,
  updateOutletOperation,
  listCinemaScreensOperation,
  createCinemaScreenOperation,
  updateCinemaScreenOperation,
  listMenuCategoriesOperation,
  createMenuCategoryOperation,
  updateMenuCategoryOperation,
  deleteMenuCategoryOperation,
  listMenuItemsAdminOperation,
  createMenuItemOperation,
  updateMenuItemOperation,
  setMenuItemAvailabilityOperation,
  listStaffOperation,
  createStaffMemberOperation,
  updateStaffMemberOperation,
  listApprovalPoliciesOperation,
  updateApprovalPolicyOperation,
} from '../../domain/admin-service.ts';
import {
  listRoleTemplates,
  assignStaffRole,
  revokeStaffRole,
} from '../../domain/rbac-service.ts';
import {
  listModifierGroupsAdminOperation,
  getModifierGroupAdminOperation,
  createModifierGroupOperation,
  updateModifierGroupOperation,
  listModifierOptionsAdminOperation,
  createModifierOptionOperation,
  updateModifierOptionOperation,
  listMenuItemModifierGroupsOperation,
  replaceMenuItemModifierGroupsOperation,
  assignModifierGroupToItemOperation,
  detachModifierGroupFromItemOperation,
} from '../../domain/modifier-service.ts';
import { DomainError } from '../../plugins/error-handler.ts';

export const adminRoutes: FastifyPluginAsync = async (fastify) => {
  // ───────────────────────────────────────────────────────────────────────────
  // ADM-001: Business & Outlet Settings
  // ─────────────────────────────────────────────────────────────────────────

  fastify.get('/admin/business', async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.staffPrincipal;
    if (!principal) {
      throw new DomainError('unauthorized', 'Staff authentication required', 401);
    }

    const business = await fastify.withStaffTenantTransaction(principal, async (tx) => {
      return getBusinessOperation(tx, { tenantId: principal.tenantId });
    });

    return reply.status(200).send({ business });
  });

  fastify.patch(
    '/admin/business',
    async (
      request: FastifyRequest<{
        Body: { name: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { name } = request.body || {};
      const business = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateBusinessOperation(tx, {
          tenantId: principal.tenantId,
          name,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ business });
    },
  );

  fastify.get('/admin/outlets', async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.staffPrincipal;
    if (!principal) {
      throw new DomainError('unauthorized', 'Staff authentication required', 401);
    }

    const outlets = await fastify.withStaffTenantTransaction(principal, async (tx) => {
      return listOutletsOperation(tx, { tenantId: principal.tenantId });
    });

    return reply.status(200).send({ outlets });
  });

  fastify.get(
    '/admin/outlets/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const outlet = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return getOutletOperation(tx, {
          tenantId: principal.tenantId,
          outletId: request.params.id,
        });
      });

      return reply.status(200).send({ outlet });
    },
  );

  fastify.patch(
    '/admin/outlets/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          name?: string;
          timezone?: string;
          business_day_cutoff_time?: string;
          primary_kitchen_station_id?: string | null;
          kds_handover_mode?: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT';
          universal_cinema_enabled?: boolean;
          universalCinemaEnabled?: boolean;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        name,
        timezone,
        business_day_cutoff_time: cutoff,
        primary_kitchen_station_id: primaryStationId,
        kds_handover_mode: handoverMode,
        universal_cinema_enabled: universalCinemaEnabledSnake,
        universalCinemaEnabled: universalCinemaEnabledCamel,
        is_active: isActive,
      } = request.body || {};

      const universalCinemaEnabled =
        universalCinemaEnabledSnake !== undefined
          ? universalCinemaEnabledSnake
          : universalCinemaEnabledCamel;

      const outlet = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateOutletOperation(tx, {
          tenantId: principal.tenantId,
          outletId: request.params.id,
          name,
          timezone,
          businessDayCutoffTime: cutoff,
          primaryKitchenStationId: primaryStationId,
          kdsHandoverMode: handoverMode,
          universalCinemaEnabled,
          isActive,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ outlet });
    },
  );

  fastify.get(
    '/admin/outlets/:id/screens',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const screens = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return listCinemaScreensOperation(tx, {
            tenantId: principal.tenantId,
            outletId: request.params.id,
          });
        },
        { targetOutletId: request.params.id },
      );

      return reply.status(200).send({ screens });
    },
  );

  fastify.post(
    '/admin/outlets/:id/screens',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          screen_code?: string;
          screenCode?: string;
          screen_label?: string;
          screenLabel?: string;
          is_active?: boolean;
          isActive?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || {};
      const screen = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return createCinemaScreenOperation(tx, {
            tenantId: principal.tenantId,
            outletId: request.params.id,
            screenCode: body.screen_code ?? body.screenCode ?? '',
            screenLabel: body.screen_label ?? body.screenLabel ?? '',
            isActive: body.is_active ?? body.isActive,
            actorPrincipal: principal,
          });
        },
        { targetOutletId: request.params.id },
      );

      return reply.status(201).send({ screen });
    },
  );

  fastify.patch(
    '/admin/outlets/:id/screens/:screenId',
    async (
      request: FastifyRequest<{
        Params: { id: string; screenId: string };
        Body: {
          screen_code?: string;
          screenCode?: string;
          screen_label?: string;
          screenLabel?: string;
          is_active?: boolean;
          isActive?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || {};
      const screen = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return updateCinemaScreenOperation(tx, {
            tenantId: principal.tenantId,
            outletId: request.params.id,
            screenId: request.params.screenId,
            screenCode: body.screen_code ?? body.screenCode,
            screenLabel: body.screen_label ?? body.screenLabel,
            isActive: body.is_active ?? body.isActive,
            actorPrincipal: principal,
          });
        },
        { targetOutletId: request.params.id },
      );

      return reply.status(200).send({ screen });
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // ADM-002: Menu Categories
  // ─────────────────────────────────────────────────────────────────────────

  fastify.get(
    '/admin/menu/categories',
    async (
      request: FastifyRequest<{
        Querystring: { active_only?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const activeOnly = request.query.active_only === 'true';
      const categories = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listMenuCategoriesOperation(tx, {
          tenantId: principal.tenantId,
          activeOnly,
        });
      });

      return reply.status(200).send({ categories });
    },
  );

  fastify.post(
    '/admin/menu/categories',
    async (
      request: FastifyRequest<{
        Body: {
          name: string;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { name, display_order: displayOrder, is_active: isActive } = request.body || {};
      const category = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createMenuCategoryOperation(tx, {
          tenantId: principal.tenantId,
          name,
          displayOrder,
          isActive,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({ category });
    },
  );

  fastify.put(
    '/admin/menu/categories/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          name?: string;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { name, display_order: displayOrder, is_active: isActive } = request.body || {};
      const category = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateMenuCategoryOperation(tx, {
          tenantId: principal.tenantId,
          categoryId: request.params.id,
          name,
          displayOrder,
          isActive,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ category });
    },
  );

  fastify.delete(
    '/admin/menu/categories/:id',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return deleteMenuCategoryOperation(tx, {
          tenantId: principal.tenantId,
          categoryId: request.params.id,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send(result);
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // ADM-002: Base Menu Items & Availability (86ing)
  // ─────────────────────────────────────────────────────────────────────────

  fastify.get(
    '/admin/menu/items',
    async (
      request: FastifyRequest<{
        Querystring: { outlet_id?: string; category_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { outlet_id: outletId, category_id: categoryId } = request.query;
      const items = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listMenuItemsAdminOperation(tx, {
          tenantId: principal.tenantId,
          outletId,
          categoryId,
        });
      });

      return reply.status(200).send({ items });
    },
  );

  fastify.post(
    '/admin/menu/items',
    async (
      request: FastifyRequest<{
        Body: {
          category_id: string;
          name: string;
          description?: string;
          master_price_paise: number;
          is_active?: boolean;
          outlet_id?: string;
          default_station_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        category_id: categoryId,
        name,
        description,
        master_price_paise: masterPricePaise,
        is_active: isActive,
        outlet_id: outletId,
        default_station_id: defaultStationId,
      } = request.body || {};

      const item = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createMenuItemOperation(tx, {
          tenantId: principal.tenantId,
          categoryId,
          name,
          description,
          masterPricePaise,
          isActive,
          outletId,
          defaultStationId,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({ item });
    },
  );

  fastify.put(
    '/admin/menu/items/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          category_id?: string;
          name?: string;
          description?: string;
          master_price_paise?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        category_id: categoryId,
        name,
        description,
        master_price_paise: masterPricePaise,
        is_active: isActive,
      } = request.body || {};

      const item = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateMenuItemOperation(tx, {
          tenantId: principal.tenantId,
          menuItemId: request.params.id,
          categoryId,
          name,
          description,
          masterPricePaise,
          isActive,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ item });
    },
  );

  fastify.patch(
    '/admin/outlets/:outletId/menu/items/:id/availability',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; id: string };
        Body: { is_available: boolean };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { is_available: isAvailable } = request.body || {};
      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return setMenuItemAvailabilityOperation(tx, {
          tenantId: principal.tenantId,
          outletId: request.params.outletId,
          menuItemId: request.params.id,
          isAvailable,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send(result);
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // ADM-005: Staff Directory & RBAC
  // ─────────────────────────────────────────────────────────────────────────

  fastify.get(
    '/admin/staff',
    async (
      request: FastifyRequest<{
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const staff = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listStaffOperation(tx, {
          tenantId: principal.tenantId,
          outletId: request.query.outlet_id,
        });
      });

      return reply.status(200).send({ staff });
    },
  );

  fastify.post(
    '/admin/staff',
    async (
      request: FastifyRequest<{
        Body: {
          name: string;
          email: string;
          phone?: string;
          role_template_id?: string;
          outlet_id?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        name,
        email,
        phone,
        role_template_id: roleTemplateId,
        outlet_id: outletId,
      } = request.body || {};

      const staffMember = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createStaffMemberOperation(tx, {
          tenantId: principal.tenantId,
          name,
          email,
          phone,
          initialRoleTemplateId: roleTemplateId,
          outletId,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({ staff: staffMember, staffMember });
    },
  );

  fastify.patch(
    '/admin/staff/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          name?: string;
          phone?: string;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { name, phone, is_active: isActive } = request.body || {};
      const staffMember = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateStaffMemberOperation(tx, {
          tenantId: principal.tenantId,
          staffUserId: request.params.id,
          name,
          phone,
          isActive,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ staff: staffMember, staffMember });
    },
  );

  fastify.get('/admin/roles', async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.staffPrincipal;
    if (!principal) {
      throw new DomainError('unauthorized', 'Staff authentication required', 401);
    }

    const roles = await fastify.withStaffTenantTransaction(principal, async (tx) => {
      const rows = await listRoleTemplates(tx, principal.tenantId);
      return rows.map((r: any) => ({
        ...r,
        name: r.role_name || r.name,
        roleName: r.role_name,
      }));
    });

    return reply.status(200).send({ roles });
  });

  fastify.post(
    '/admin/staff/roles/assign',
    async (
      request: FastifyRequest<{
        Body: {
          staff_user_id: string;
          role_template_id: string;
          outlet_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        staff_user_id: staffUserId,
        role_template_id: roleTemplateId,
        outlet_id: outletId,
      } = request.body || {};

      const assignment = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return assignStaffRole(tx, {
          actorPrincipal: principal,
          tenantId: principal.tenantId,
          targetStaffUserId: staffUserId,
          roleTemplateId,
          outletId: outletId || null,
        });
      });

      return reply.status(201).send({ assignment });
    },
  );

  fastify.post(
    '/admin/staff/roles/revoke',
    async (
      request: FastifyRequest<{
        Body: { assignment_id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const { assignment_id: assignmentId } = request.body || {};
      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return revokeStaffRole(tx, {
          actorPrincipal: principal,
          tenantId: principal.tenantId,
          assignmentId,
        });
      });

      return reply.status(200).send(result);
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // ADM-009: Approval Policies Administration
  // ─────────────────────────────────────────────────────────────────────────

  fastify.get(
    '/admin/approval-policies',
    async (
      request: FastifyRequest<{
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const policies = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listApprovalPoliciesOperation(tx, {
          tenantId: principal.tenantId,
          outletId: request.query.outlet_id,
        });
      });

      return reply.status(200).send({ policies });
    },
  );

  fastify.put(
    '/admin/approval-policies/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          is_enabled?: boolean;
          threshold_amount_paise?: number | null;
          expiry_minutes?: number;
          required_permission?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const {
        is_enabled: isEnabled,
        threshold_amount_paise: thresholdAmountPaise,
        expiry_minutes: expiryMinutes,
        required_permission: requiredPermission,
      } = request.body || {};

      const policy = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateApprovalPolicyOperation(tx, {
          tenantId: principal.tenantId,
          policyId: request.params.id,
          isEnabled,
          thresholdAmountPaise,
          expiryMinutes,
          requiredPermission,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({ policy });
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // SP-21 / WS-MOD-01: Relational Menu Modifier Administration
  // (No physical deletes — soft-deactivate via is_active = false)
  // ───────────────────────────────────────────────────────────────────────────

  fastify.get(
    '/admin/menu/modifier-groups',
    async (
      request: FastifyRequest<{
        Querystring: { include_inactive?: string; include_options?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const includeInactive = request.query.include_inactive !== 'false';
      const includeOptions = request.query.include_options !== 'false';

      const modifierGroups = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listModifierGroupsAdminOperation(tx, {
          tenantId: principal.tenantId,
          includeInactive,
          includeOptions,
        });
      });

      return reply.status(200).send({
        modifier_groups: modifierGroups.map((g) => ({
          id: g.id,
          tenant_id: g.tenantId,
          name: g.name,
          description: g.description,
          selection_mode: g.selectionMode,
          min_selections: g.minSelections,
          max_selections: g.maxSelections,
          is_required: g.isRequired,
          display_order: g.displayOrder,
          is_active: g.isActive,
          created_at: g.createdAt,
          updated_at: g.updatedAt,
          ...(g.options
            ? {
                options: g.options.map((o) => ({
                  id: o.id,
                  tenant_id: o.tenantId,
                  modifier_group_id: o.modifierGroupId,
                  name: o.name,
                  description: o.description,
                  price_paise: o.pricePaise,
                  max_quantity_per_item: o.maxQuantityPerItem,
                  display_order: o.displayOrder,
                  is_active: o.isActive,
                  created_at: o.createdAt,
                  updated_at: o.updatedAt,
                })),
              }
            : {}),
        })),
      });
    },
  );

  fastify.get(
    '/admin/menu/modifier-groups/:groupId',
    async (
      request: FastifyRequest<{ Params: { groupId: string } }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const g = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return getModifierGroupAdminOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
        });
      });

      return reply.status(200).send({
        modifier_group: {
          id: g.id,
          tenant_id: g.tenantId,
          name: g.name,
          description: g.description,
          selection_mode: g.selectionMode,
          min_selections: g.minSelections,
          max_selections: g.maxSelections,
          is_required: g.isRequired,
          display_order: g.displayOrder,
          is_active: g.isActive,
          created_at: g.createdAt,
          updated_at: g.updatedAt,
          options: (g.options ?? []).map((o) => ({
            id: o.id,
            tenant_id: o.tenantId,
            modifier_group_id: o.modifierGroupId,
            name: o.name,
            description: o.description,
            price_paise: o.pricePaise,
            max_quantity_per_item: o.maxQuantityPerItem,
            display_order: o.displayOrder,
            is_active: o.isActive,
            created_at: o.createdAt,
            updated_at: o.updatedAt,
          })),
        },
      });
    },
  );

  fastify.post(
    '/admin/menu/modifier-groups',
    async (
      request: FastifyRequest<{
        Body: {
          name: string;
          description?: string | null;
          selection_mode: 'SINGLE' | 'MULTIPLE';
          min_selections?: number;
          max_selections?: number;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const b = request.body || ({} as any);
      const g = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createModifierGroupOperation(tx, {
          tenantId: principal.tenantId,
          name: b.name,
          description: b.description,
          selectionMode: b.selection_mode,
          minSelections: b.min_selections,
          maxSelections: b.max_selections,
          displayOrder: b.display_order,
          isActive: b.is_active,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({
        modifier_group: {
          id: g.id,
          tenant_id: g.tenantId,
          name: g.name,
          description: g.description,
          selection_mode: g.selectionMode,
          min_selections: g.minSelections,
          max_selections: g.maxSelections,
          is_required: g.isRequired,
          display_order: g.displayOrder,
          is_active: g.isActive,
          created_at: g.createdAt,
          updated_at: g.updatedAt,
          options: [],
        },
      });
    },
  );

  fastify.put(
    '/admin/menu/modifier-groups/:groupId',
    async (
      request: FastifyRequest<{
        Params: { groupId: string };
        Body: {
          name?: string;
          description?: string | null;
          selection_mode?: 'SINGLE' | 'MULTIPLE';
          min_selections?: number;
          max_selections?: number;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const b = request.body || {};
      const g = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateModifierGroupOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          name: b.name,
          description: b.description,
          selectionMode: b.selection_mode,
          minSelections: b.min_selections,
          maxSelections: b.max_selections,
          displayOrder: b.display_order,
          isActive: b.is_active,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        modifier_group: {
          id: g.id,
          tenant_id: g.tenantId,
          name: g.name,
          description: g.description,
          selection_mode: g.selectionMode,
          min_selections: g.minSelections,
          max_selections: g.maxSelections,
          is_required: g.isRequired,
          display_order: g.displayOrder,
          is_active: g.isActive,
          created_at: g.createdAt,
          updated_at: g.updatedAt,
        },
      });
    },
  );

  fastify.post(
    '/admin/menu/modifier-groups/:groupId/deactivate',
    async (
      request: FastifyRequest<{ Params: { groupId: string } }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const g = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateModifierGroupOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          isActive: false,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        modifier_group: {
          id: g.id,
          tenant_id: g.tenantId,
          name: g.name,
          description: g.description,
          selection_mode: g.selectionMode,
          min_selections: g.minSelections,
          max_selections: g.maxSelections,
          is_required: g.isRequired,
          display_order: g.displayOrder,
          is_active: g.isActive,
          created_at: g.createdAt,
          updated_at: g.updatedAt,
        },
      });
    },
  );

  fastify.get(
    '/admin/menu/modifier-groups/:groupId/options',
    async (
      request: FastifyRequest<{
        Params: { groupId: string };
        Querystring: { include_inactive?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const includeInactive = request.query.include_inactive !== 'false';
      const options = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listModifierOptionsAdminOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          includeInactive,
        });
      });

      return reply.status(200).send({
        options: options.map((o) => ({
          id: o.id,
          tenant_id: o.tenantId,
          modifier_group_id: o.modifierGroupId,
          name: o.name,
          description: o.description,
          price_paise: o.pricePaise,
          max_quantity_per_item: o.maxQuantityPerItem,
          display_order: o.displayOrder,
          is_active: o.isActive,
          created_at: o.createdAt,
          updated_at: o.updatedAt,
        })),
      });
    },
  );

  fastify.post(
    '/admin/menu/modifier-groups/:groupId/options',
    async (
      request: FastifyRequest<{
        Params: { groupId: string };
        Body: {
          name: string;
          description?: string | null;
          price_paise: number;
          max_quantity_per_item?: number;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const b = request.body || ({} as any);
      const o = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createModifierOptionOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          name: b.name,
          description: b.description,
          pricePaise: b.price_paise,
          maxQuantityPerItem: b.max_quantity_per_item,
          displayOrder: b.display_order,
          isActive: b.is_active,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({
        option: {
          id: o.id,
          tenant_id: o.tenantId,
          modifier_group_id: o.modifierGroupId,
          name: o.name,
          description: o.description,
          price_paise: o.pricePaise,
          max_quantity_per_item: o.maxQuantityPerItem,
          display_order: o.displayOrder,
          is_active: o.isActive,
          created_at: o.createdAt,
          updated_at: o.updatedAt,
        },
      });
    },
  );

  fastify.put(
    '/admin/menu/modifier-groups/:groupId/options/:optionId',
    async (
      request: FastifyRequest<{
        Params: { groupId: string; optionId: string };
        Body: {
          name?: string;
          description?: string | null;
          price_paise?: number;
          max_quantity_per_item?: number;
          display_order?: number;
          is_active?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const b = request.body || {};
      const o = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateModifierOptionOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          optionId: request.params.optionId,
          name: b.name,
          description: b.description,
          pricePaise: b.price_paise,
          maxQuantityPerItem: b.max_quantity_per_item,
          displayOrder: b.display_order,
          isActive: b.is_active,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        option: {
          id: o.id,
          tenant_id: o.tenantId,
          modifier_group_id: o.modifierGroupId,
          name: o.name,
          description: o.description,
          price_paise: o.pricePaise,
          max_quantity_per_item: o.maxQuantityPerItem,
          display_order: o.displayOrder,
          is_active: o.isActive,
          created_at: o.createdAt,
          updated_at: o.updatedAt,
        },
      });
    },
  );

  fastify.post(
    '/admin/menu/modifier-groups/:groupId/options/:optionId/deactivate',
    async (
      request: FastifyRequest<{ Params: { groupId: string; optionId: string } }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const o = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateModifierOptionOperation(tx, {
          tenantId: principal.tenantId,
          groupId: request.params.groupId,
          optionId: request.params.optionId,
          isActive: false,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        option: {
          id: o.id,
          tenant_id: o.tenantId,
          modifier_group_id: o.modifierGroupId,
          name: o.name,
          description: o.description,
          price_paise: o.pricePaise,
          max_quantity_per_item: o.maxQuantityPerItem,
          display_order: o.displayOrder,
          is_active: o.isActive,
          created_at: o.createdAt,
          updated_at: o.updatedAt,
        },
      });
    },
  );

  // Menu-Item <-> Modifier-Group Assignments (mandatory L1 FOR UPDATE first)
  fastify.get(
    '/admin/menu/items/:itemId/modifier-groups',
    async (
      request: FastifyRequest<{ Params: { itemId: string } }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const assignments = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listMenuItemModifierGroupsOperation(tx, {
          tenantId: principal.tenantId,
          menuItemId: request.params.itemId,
        });
      });

      return reply.status(200).send({
        assignments: assignments.map((a) => ({
          menu_item_id: a.menuItemId,
          modifier_group_id: a.modifierGroupId,
          display_order: a.displayOrder,
          group_name: a.groupName,
          selection_mode: a.selectionMode,
          min_selections: a.minSelections,
          max_selections: a.maxSelections,
          is_required: a.isRequired,
          is_active: a.isActive,
          created_at: a.createdAt,
        })),
      });
    },
  );

  fastify.put(
    '/admin/menu/items/:itemId/modifier-groups',
    async (
      request: FastifyRequest<{
        Params: { itemId: string };
        Body: {
          assignments: Array<{ modifier_group_id: string; display_order: number }>;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const rawAssignments = request.body?.assignments;
      const assignments = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return replaceMenuItemModifierGroupsOperation(tx, {
          tenantId: principal.tenantId,
          menuItemId: request.params.itemId,
          assignments: Array.isArray(rawAssignments)
            ? rawAssignments.map((a, idx) => ({
                modifierGroupId: a.modifier_group_id,
                displayOrder: a.display_order ?? idx,
              }))
            : [],
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        assignments: assignments.map((a) => ({
          menu_item_id: a.menuItemId,
          modifier_group_id: a.modifierGroupId,
          display_order: a.displayOrder,
          group_name: a.groupName,
          selection_mode: a.selectionMode,
          min_selections: a.minSelections,
          max_selections: a.maxSelections,
          is_required: a.isRequired,
          is_active: a.isActive,
          created_at: a.createdAt,
        })),
      });
    },
  );

  fastify.post(
    '/admin/menu/items/:itemId/modifier-groups',
    async (
      request: FastifyRequest<{
        Params: { itemId: string };
        Body: { modifier_group_id: string; display_order?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const b = request.body || ({} as any);
      const assignments = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return assignModifierGroupToItemOperation(tx, {
          tenantId: principal.tenantId,
          menuItemId: request.params.itemId,
          modifierGroupId: b.modifier_group_id,
          displayOrder: b.display_order,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({
        assignments: assignments.map((a) => ({
          menu_item_id: a.menuItemId,
          modifier_group_id: a.modifierGroupId,
          display_order: a.displayOrder,
          group_name: a.groupName,
          selection_mode: a.selectionMode,
          min_selections: a.minSelections,
          max_selections: a.maxSelections,
          is_required: a.isRequired,
          is_active: a.isActive,
          created_at: a.createdAt,
        })),
      });
    },
  );

  fastify.delete(
    '/admin/menu/items/:itemId/modifier-groups/:groupId',
    async (
      request: FastifyRequest<{ Params: { itemId: string; groupId: string } }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }
      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return detachModifierGroupFromItemOperation(tx, {
          tenantId: principal.tenantId,
          menuItemId: request.params.itemId,
          modifierGroupId: request.params.groupId,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        menu_item_id: result.menuItemId,
        modifier_group_id: result.modifierGroupId,
        detached: result.detached,
      });
    },
  );
};
