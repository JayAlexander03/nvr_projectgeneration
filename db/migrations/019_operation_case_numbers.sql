-- Notices and Plans are kept under the case number exactly as BLM writes it
-- (NVNV106038148: the state, then the office). The first copy shortened it,
-- which made one case number equal a mining claim's serial number. The table
-- is only a copy of BLM's two layers: it is emptied here and the next sync of
-- `notices` and `plans` fills it again.
DELETE FROM claims.operation;
