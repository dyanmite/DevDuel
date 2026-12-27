-- Added after the first release. Every statement runs on every deploy, in its own transaction,
-- so each must be safe to run again. One at a time, because holding several table locks can deadlock with live handovers.

-- when a manager last asked "do you still have it?"
alter table clubs add column if not exists check_at timestamptz;

-- when the holder last said yes
alter table custody add column if not exists seen_at timestamptz;

-- how it looked when this turn began
alter table handovers add column if not exists before_photo uuid references photos on delete set null;
