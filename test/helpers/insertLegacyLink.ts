import type { Database } from 'better-sqlite3';

export interface LegacyLinkRow {
  id: string;
  namespace: string;
  fromId: string;
  toId: string;
  linkType: string;
  validFrom: number;
  validUntil: number | null;
  sourceEpisodeId: string;
}

/**
 * Insert a link row directly, bypassing `writeLink` validation.
 *
 * Versions before the link temporal-consistency rule accepted a link whose
 * `validFrom` predates one of its endpoints. Such rows are never rewritten on
 * upgrade, so traversal must still prune them. Tests use this helper to
 * recreate those stored rows.
 */
export function insertLegacyLink(db: Database, link: LegacyLinkRow): void {
  db.prepare(
    `INSERT INTO trageti_links (id, namespace, from_id, to_id, link_type, valid_from, valid_until, source_episode_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    link.id,
    link.namespace,
    link.fromId,
    link.toId,
    link.linkType,
    link.validFrom,
    link.validUntil,
    link.sourceEpisodeId,
    new Date().toISOString(),
  );
}
