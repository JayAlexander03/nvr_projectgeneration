-- Lode or placer as other sources say it of the same mine. MRDS stands first for a mine and seldom says which it is;
-- the state's record of the same mine often does. Worked out again by markMineRepeats of src/sync/mines.js at every load,
-- and used only where deposit_kind is empty.
ALTER TABLE geo.mrds ADD COLUMN repeat_kind text CHECK (repeat_kind IN ('lode', 'placer', 'both'));
