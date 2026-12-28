// Withdrawals BLM publishes no outline for. They are in no figure and on no map, so where their land description
// names the ground of a candidate or of a cell, that has to be said in words.
'use strict';

// The ones that close land, or may.
const UNMAPPED = "w.is_current AND w.geom IS NULL AND (w.effect IS DISTINCT FROM 'open' OR w.plat_note IS NOT NULL)";

// Those that name any of the sections given, each with the ids of the sections it names. An id may be that of a
// township without sections, as its cells have it, or of a section without a number on record (36 in T40S R21E of Utah):
// then any section named there counts that is not itself on record.
async function unmappedOn(db, ids) {
  if (ids.length === 0) return [];
  return (await db.query(
    `WITH place AS (
       SELECT section_id AS id, plss_id AS plss, ltrim(label, '0') AS section FROM land.section WHERE section_id = ANY ($1) AND label ~ '^[0-9]+$'
       UNION ALL SELECT section_id, plss_id, NULL FROM land.section WHERE section_id = ANY ($1) AND (label IS NULL OR label ~ '^UN')
       UNION ALL SELECT plss_id, plss_id, NULL FROM land.township WHERE plss_id = ANY ($1)
     ), town AS (
       SELECT DISTINCT plss, concat_ws(' ', substr(plss, 1, 2), substr(plss, 3, 2), substr(plss, 5, 5), substr(plss, 10, 5)) || ' ' AS named FROM place
     ), told AS (
       SELECT w.case_number, town.plss, trim(p) AS said FROM land.withdrawal w JOIN town ON strpos(w.land_description, town.named) > 0, regexp_split_to_table(w.land_description, '[|]') AS p
        WHERE ${UNMAPPED} AND starts_with(trim(p), town.named)
     ), found AS (
       SELECT t.case_number, array_agg(DISTINCT place.id ORDER BY place.id) AS places
         FROM told t JOIN place ON place.plss = t.plss
          AND CASE WHEN place.section IS NOT NULL THEN ltrim(split_part(t.said, ' ', 5), '0') = place.section
              ELSE NOT EXISTS (SELECT 1 FROM land.section k WHERE k.plss_id = place.plss AND ltrim(k.label, '0') = ltrim(split_part(t.said, ' ', 5), '0')) END
        GROUP BY 1
     )
     SELECT w.case_number, w.case_name, coalesce(w.effect::text, 'undecided') AS effect, w.plat_note, w.plat_effect, f.places
       FROM found f JOIN land.withdrawal w USING (case_number) WHERE ${UNMAPPED} ORDER BY w.case_number`,
    [ids]
  )).rows;
}

// Whether one of them closes its land to the commodity, or may: one not decided, and one that spares metals where the
// commodity may not count as one.
const mayCloseTo = (w, commodity) => w.effect === 'closes' || w.effect === 'undecided' || (w.effect === 'closes_nonmetallic' && (!commodity.is_metal || Boolean(commodity.metals_doubt)));

module.exports = { UNMAPPED, unmappedOn, mayCloseTo };
