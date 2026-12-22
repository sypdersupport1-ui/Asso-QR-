CREATE TABLE "outlets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"timezone" text NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"tax_enabled" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_outlets_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'Active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "staff_outlet_assignments" (
	"tenant_id" uuid NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_outlet_assignments_tenant_id_staff_user_id_outlet_id_pk" PRIMARY KEY("tenant_id","staff_user_id","outlet_id")
);
--> statement-breakpoint
CREATE TABLE "staff_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_staff_users_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "uq_staff_users_tenant_email" UNIQUE("tenant_id","email")
);
--> statement-breakpoint
CREATE TABLE "menu_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_menu_categories_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "menu_item_outlet_overrides" (
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"override_price_paise" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_item_outlet_overrides_tenant_id_outlet_id_menu_item_id_pk" PRIMARY KEY("tenant_id","outlet_id","menu_item_id")
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"master_price_paise" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_menu_items_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "guest_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"context_generation" integer NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "qr_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"token" text NOT NULL,
	"is_revoked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qr_contexts_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "service_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"label" text NOT NULL,
	"context_type" text NOT NULL,
	"uses_table_session" boolean DEFAULT true NOT NULL,
	"context_generation" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_service_contexts_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id")
);
--> statement-breakpoint
CREATE TABLE "table_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"status" text DEFAULT 'Open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "uq_table_sessions_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "chk_table_sessions_status" CHECK (status IN ('Open', 'Closed'))
);
--> statement-breakpoint
CREATE TABLE "bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"session_id" uuid,
	"subtotal_paise" integer DEFAULT 0 NOT NULL,
	"tax_paise" integer DEFAULT 0 NOT NULL,
	"round_off_paise" integer DEFAULT 0 NOT NULL,
	"total_payable_paise" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'Open' NOT NULL,
	"closure_kind" text,
	"written_off_amount_paise" integer DEFAULT 0 NOT NULL,
	"closed_by_staff_id" uuid,
	"closure_reason" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_bills_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "chk_bills_status" CHECK (status IN ('Open', 'Closed')),
	CONSTRAINT "chk_bills_closure_kind" CHECK (closure_kind IS NULL OR closure_kind IN ('Settled', 'WrittenOff')),
	CONSTRAINT "chk_bills_status_closure_coherence" CHECK ((status = 'Open' AND closure_kind IS NULL AND closed_at IS NULL AND closed_by_staff_id IS NULL AND closure_reason IS NULL AND written_off_amount_paise = 0)
          OR
          (status = 'Closed' AND closure_kind IS NOT NULL AND closed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"snapshot_item_name" text NOT NULL,
	"snapshot_base_price_paise" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_subtotal_paise" integer NOT NULL,
	"tax_paise" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_order_lines_quantity_positive" CHECK (quantity > 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"session_id" uuid,
	"bill_id" uuid,
	"guest_session_id" uuid,
	"order_type" text DEFAULT 'DineIn' NOT NULL,
	"status" text DEFAULT 'AwaitingStaffAcceptance' NOT NULL,
	"business_date" date,
	"daily_order_number" integer,
	"subtotal_paise" integer NOT NULL,
	"tax_paise" integer DEFAULT 0 NOT NULL,
	"total_paise" integer NOT NULL,
	"customer_notes" text,
	"tracking_token" text NOT NULL,
	"accepted_by_staff_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"terminal_at" timestamp with time zone,
	CONSTRAINT "orders_tracking_token_unique" UNIQUE("tracking_token"),
	CONSTRAINT "uq_orders_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "uq_orders_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "chk_orders_status_valid" CHECK (status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')),
	CONSTRAINT "chk_orders_release_numbering_coherence" CHECK ((
        status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Rejected', 'Expired')
        AND released_at IS NULL
        AND business_date IS NULL
        AND daily_order_number IS NULL
      )
      OR
      (
        status IN ('Released', 'Completed')
        AND released_at IS NOT NULL
        AND business_date IS NOT NULL
        AND daily_order_number IS NOT NULL
      )
      OR
      (
        status = 'Cancelled'
        AND (
          (released_at IS NULL AND business_date IS NULL AND daily_order_number IS NULL)
          OR
          (released_at IS NOT NULL AND business_date IS NOT NULL AND daily_order_number IS NOT NULL)
        )
      )),
	CONSTRAINT "chk_orders_bill_binding_coherence" CHECK ((status = 'AwaitingStaffAcceptance' AND bill_id IS NULL)
      OR
      (status != 'AwaitingStaffAcceptance' AND (bill_id IS NOT NULL OR status IN ('Rejected', 'Expired', 'Cancelled'))))
);
--> statement-breakpoint
CREATE TABLE "outlet_order_counters" (
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"last_order_number" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlet_order_counters_tenant_id_outlet_id_business_date_pk" PRIMARY KEY("tenant_id","outlet_id","business_date")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer,
	"response_body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "uq_idempotency_keys_scope" UNIQUE("tenant_id","outlet_id","scope","idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "outlets" ADD CONSTRAINT "outlets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_outlet_assignments" ADD CONSTRAINT "staff_outlet_assignments_tenant_id_staff_user_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","staff_user_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_outlet_assignments" ADD CONSTRAINT "staff_outlet_assignments_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_outlet_overrides" ADD CONSTRAINT "menu_item_outlet_overrides_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_outlet_overrides" ADD CONSTRAINT "menu_item_outlet_overrides_tenant_id_menu_item_id_menu_items_tenant_id_id_fk" FOREIGN KEY ("tenant_id","menu_item_id") REFERENCES "public"."menu_items"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_tenant_id_category_id_menu_categories_tenant_id_id_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."menu_categories"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_tenant_id_outlet_id_context_id_service_contexts_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","context_id") REFERENCES "public"."service_contexts"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_contexts" ADD CONSTRAINT "qr_contexts_tenant_id_outlet_id_context_id_service_contexts_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","context_id") REFERENCES "public"."service_contexts"("tenant_id","outlet_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contexts" ADD CONSTRAINT "service_contexts_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_tenant_id_outlet_id_context_id_service_contexts_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","context_id") REFERENCES "public"."service_contexts"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_tenant_id_outlet_id_session_id_table_sessions_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","session_id") REFERENCES "public"."table_sessions"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_tenant_id_closed_by_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","closed_by_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_tenant_id_order_id_orders_tenant_id_id_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_tenant_id_menu_item_id_menu_items_tenant_id_id_fk" FOREIGN KEY ("tenant_id","menu_item_id") REFERENCES "public"."menu_items"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_outlet_id_context_id_service_contexts_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","context_id") REFERENCES "public"."service_contexts"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_outlet_id_session_id_table_sessions_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","session_id") REFERENCES "public"."table_sessions"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_outlet_id_bill_id_bills_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","bill_id") REFERENCES "public"."bills"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_accepted_by_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","accepted_by_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outlet_order_counters" ADD CONSTRAINT "outlet_order_counters_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_table_sessions_single_open" ON "table_sessions" USING btree ("tenant_id","outlet_id","context_id") WHERE status = 'Open';--> statement-breakpoint
CREATE UNIQUE INDEX "idx_orders_daily_number_unique" ON "orders" USING btree ("tenant_id","outlet_id","business_date","daily_order_number") WHERE daily_order_number IS NOT NULL;