-- Only for a fresh, empty QA database. Never run this bootstrap against production.
create table public.nigusina_orders (id text primary key,
    table_name text not null,
    items jsonb DEFAULT '[]'::jsonb not null,
    note text DEFAULT ''::text not null,
    subtotal numeric DEFAULT 0 not null,
    status text DEFAULT 'PENDIENTE'::text not null,
    prep_time text DEFAULT '15–20 min'::text not null,
    verify_code text DEFAULT ''::text not null,
    created_at timestamp with time zone DEFAULT now() not null,
    restaurant_slug text DEFAULT 'nigusina'::text not null);
alter table public.nigusina_orders enable row level security;
create table public.nigusina_payments (id text primary key,
    restaurant_slug text not null,
    restaurant_name text DEFAULT ''::text not null,
    concept text DEFAULT 'Mensualidad'::text not null,
    amount numeric DEFAULT 0 not null,
    currency text DEFAULT 'USD'::text not null,
    method text DEFAULT 'Stripe / Tarjeta'::text not null,
    reference_code text DEFAULT ''::text not null,
    proof_image text DEFAULT ''::text not null,
    status text DEFAULT 'CONFIRMADO'::text not null,
    notes text DEFAULT ''::text not null,
    paid_at timestamp with time zone DEFAULT now() not null);
alter table public.nigusina_payments enable row level security;
create table public.nigusina_restaurants (slug text primary key,
    name text not null,
    status text DEFAULT 'ACTIVO'::text not null,
    admin_pin text DEFAULT ''::text not null,
    created_at timestamp with time zone DEFAULT now() not null,
    plan_name text DEFAULT 'Prueba 7 Días'::text not null,
    monthly_amount numeric DEFAULT 0 not null,
    currency text DEFAULT 'USD'::text not null,
    next_due_date date,
    payment_link text DEFAULT ''::text not null,
    owner_phone text DEFAULT ''::text not null);
alter table public.nigusina_restaurants enable row level security;
create table public.nigusina_state (id text primary key,
    payload jsonb not null,
    updated_at timestamp with time zone DEFAULT now() not null);
alter table public.nigusina_state enable row level security;
CREATE INDEX idx_nigusina_orders_restaurant_slug ON public.nigusina_orders USING btree (restaurant_slug, created_at DESC);
CREATE INDEX idx_nigusina_payments_slug_date ON public.nigusina_payments USING btree (restaurant_slug, paid_at DESC);
revoke all on public.nigusina_state, public.nigusina_restaurants, public.nigusina_payments, public.nigusina_orders from anon, authenticated, public;
