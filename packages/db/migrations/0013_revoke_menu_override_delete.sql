-- Revoke unnecessary DELETE privilege on menu_item_outlet_overrides from runtime role asso_app_user (Phase 2D.2.1)
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE DELETE ON TABLE "menu_item_outlet_overrides" FROM asso_app_user;
  END IF;
END $$;
