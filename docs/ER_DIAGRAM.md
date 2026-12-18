# ER Diagram

```mermaid
erDiagram
  users ||--o{ refresh_tokens : has
  users ||--o{ properties : manages
  users ||--o{ inventory_holds : places
  users ||--o{ reservations : owns
  users ||--o{ notifications : receives
  users ||--o{ audit_logs : acts
  properties ||--o{ room_types : offers
  properties ||--o{ seasonal_rates : prices
  properties ||--o{ reservations : hosts
  room_types ||--o{ room_inventory : "one row per night"
  room_types ||--o{ rate_plans : sells
  room_types ||--o{ inventory_holds : holds
  rate_plans ||--o{ inventory_holds : quoted_by
  rate_plans ||--o{ reservations : booked_on
  inventory_holds ||--o| reservations : "backs (unique hold_id)"
  reservations ||--o{ payments : paid_by
  reservations ||--o{ refunds : refunded_by
  payments ||--o{ refunds : refunds

  users { uuid id PK  text email UK  text password_hash  enum role  bool is_active }
  refresh_tokens { uuid id PK  uuid user_id FK  text token_hash UK  uuid family_id  timestamptz revoked_at  uuid replaced_by_id }
  properties { uuid id PK  uuid manager_id FK  text slug UK  text city  text timezone  text check_in_time  int star_rating  enum status  text external_ref UK }
  room_types { uuid id PK  uuid property_id FK  text name  int base_occupancy  int max_occupancy  int total_rooms }
  room_inventory { uuid id PK  uuid room_type_id FK  date date  int total_units  int held_units  int booked_units }
  rate_plans { uuid id PK  uuid room_type_id FK  text code  numeric base_rate  numeric discount_percent  enum cancellation_policy }
  seasonal_rates { uuid id PK  uuid property_id FK  date start_date  date end_date  numeric multiplier }
  inventory_holds { uuid id PK  uuid user_id FK  uuid room_type_id FK  uuid rate_plan_id FK  date check_in  date check_out  int units  enum status  timestamptz expires_at  jsonb quote }
  reservations { uuid id PK  text reference UK  uuid hold_id FK,UK  enum status  numeric total_amount  jsonb price_breakdown  int failed_payment_count }
  payments { uuid id PK  uuid reservation_id FK  text provider_ref UK  numeric amount  enum status  text failure_reason }
  refunds { uuid id PK  uuid payment_id FK  uuid reservation_id FK  numeric amount  numeric cancellation_fee  enum status  int attempts }
  webhook_events { uuid id PK  text provider  text event_id  timestamptz processed_at }
  idempotency_keys { uuid id PK  uuid user_id  text key  text request_hash  int status_code  jsonb response_body }
  audit_logs { uuid id PK  uuid actor_id FK  text action  text entity_type  text entity_id  jsonb metadata  text request_id }
```

`webhook_events (provider, event_id)`, `idempotency_keys (user_id, key)` and the partial unique indexes on `payments` and `refunds` are the database-level duplicate guards.
