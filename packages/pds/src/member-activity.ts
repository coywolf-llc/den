// Only an observed transition from a current ready index can mint this proof.
// Both generations start equal and advance together on each activity change.
export const validPause = `
	SELECT 1 FROM member_pause p JOIN repo_state r USING(id) JOIN member_media m USING(id)
	WHERE r.id=1 AND r.active=0 AND m.phase='ready' AND m.retired=0
	AND p.head IS r.root_cid AND p.rev IS r.rev AND m.indexedHead IS p.head
	AND p.generation=m.generation AND p.generation=m.indexedGeneration`;

export const validSeal = `
	SELECT 1 FROM member_recovery c JOIN repo_state r USING(id) JOIN member_media m USING(id)
	WHERE r.id=1 AND r.active=0 AND m.phase='sealed' AND m.retired=0
	AND c.head=r.root_cid AND c.rev=r.rev AND c.generation=m.generation AND c.complete=1`;

export const incompletePicture = `
	SELECT 1 FROM record_blob b LEFT JOIN member_file f ON f.cid=b.blobCid
	WHERE b.issue IS NOT NULL OR b.visible<>0 OR b.recordCid IS NULL
	OR f.state IS NOT 'ready' OR b.verified IS NULL OR b.verified IS NOT f.incarnation
	OR b.declaredSize IS NOT f.size OR b.declaredMime IS NOT f.mime LIMIT 1`;

export function initializeActivity(sql: SqlStorage) {
	// Replace the PR 27 activity trigger and the original seal-only guards
	// once, inside schema initialization. Never synthesize a pause on startup.
	if (
		!sql
			.exec(
				"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='member_pause'",
			)
			.toArray().length
	) {
		sql.exec(`
			DROP TRIGGER IF EXISTS member_activity;
			DROP TRIGGER IF EXISTS member_inactive;
			DROP TRIGGER IF EXISTS member_no_reopen;
			CREATE TABLE member_pause (
				id INTEGER PRIMARY KEY CHECK(id=1),
				head TEXT, rev TEXT, generation INTEGER NOT NULL
			);
		`);
	}

	sql.exec(`
		CREATE TRIGGER IF NOT EXISTS member_pause_dirty
		AFTER UPDATE OF generation,indexedGeneration,indexedHead,phase,retired ON member_media
		WHEN EXISTS(SELECT 1 FROM member_pause) BEGIN
			DELETE FROM member_pause;
		END;
		CREATE TRIGGER IF NOT EXISTS member_pause_invalid AFTER DELETE ON member_pause
		WHEN (SELECT active FROM repo_state WHERE id=1)=0 BEGIN
			UPDATE member_media SET phase='closed' WHERE id=1;
		END;

		-- A combined write cannot use the previous head to authorize a new one.
		CREATE TRIGGER IF NOT EXISTS member_activity_head BEFORE UPDATE OF root_cid,rev ON repo_state
		WHEN NEW.active<>OLD.active BEGIN SELECT RAISE(ABORT,'MediaSealRequired'); END;
		-- The managed singleton already exists. REPLACE must not skip the
		-- UPDATE guards. Schema startup uses INSERT OR IGNORE.
		CREATE TRIGGER IF NOT EXISTS member_activity_replace AFTER INSERT ON repo_state
		BEGIN SELECT RAISE(ABORT,'MediaSealRequired'); END;

		-- Enforce both paths even for older code that updates active directly.
		CREATE TRIGGER IF NOT EXISTS member_no_reopen BEFORE UPDATE OF active ON repo_state
		WHEN NEW.active=1 AND OLD.active<>1 AND NOT EXISTS(${validPause}) BEGIN
			SELECT RAISE(ABORT,'MediaSealRequired') WHERE NOT EXISTS(${validSeal});
			SELECT RAISE(ABORT,'RecoveryIncomplete') WHERE EXISTS(
				SELECT 1 FROM member_recovery WHERE total<>matched OR total<>(SELECT count(*) FROM record_blob)
			) OR EXISTS(${incompletePicture});
		END;

		-- The guard above has confirmed one of two mutually exclusive proofs.
		-- Keep the reference scan entirely out of a normal pause or resume.
		CREATE TRIGGER IF NOT EXISTS member_activate_sealed AFTER UPDATE OF active ON repo_state
		WHEN NEW.active=1 AND OLD.active<>1 AND EXISTS(SELECT 1 FROM member_media WHERE phase='sealed') BEGIN
			DELETE FROM member_recovery;
			UPDATE record_blob SET visible=1,verified=NULL;
			UPDATE member_media SET phase='ready',indexedHead=NEW.root_cid,
				generation=generation+1,indexedGeneration=generation+1 WHERE id=1;
		END;

		CREATE TRIGGER IF NOT EXISTS member_activity AFTER UPDATE OF active ON repo_state
		WHEN NEW.active<>OLD.active AND (NEW.active=0 OR EXISTS(SELECT 1 FROM member_pause)) BEGIN
			DELETE FROM member_pause;
			UPDATE member_media SET generation=generation+1,indexedGeneration=indexedGeneration+1 WHERE id=1;
			INSERT INTO member_pause(id,head,rev,generation)
				SELECT id,NEW.root_cid,NEW.rev,generation FROM member_media
				WHERE id=1 AND OLD.active=1 AND NEW.active=0 AND phase='ready' AND retired=0
				AND indexedHead IS NEW.root_cid AND generation=indexedGeneration;
		END;
	`);

	// Stage expiry changes neither a reference nor a file. All writes to the
	// three protected tables, even if subsequently reversed, end the pause.
	for (const table of ["blocks", "record_blob", "member_file"]) {
		for (const action of ["INSERT", "UPDATE", "DELETE"]) {
			sql.exec(`CREATE TRIGGER IF NOT EXISTS pause_${table}_${action}
				AFTER ${action} ON ${table} WHEN EXISTS(SELECT 1 FROM member_pause)
				BEGIN DELETE FROM member_pause; END;`);
		}
	}
}
