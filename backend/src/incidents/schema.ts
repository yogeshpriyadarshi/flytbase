export const schema = `
  CREATE TABLE incidents (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    ownerId TEXT NOT NULL,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER CHECK(endedAt >= startedAt),
    FOREIGN KEY(id, ownerId) REFERENCES participants(incidentId, id)
      DEFERRABLE INITIALLY DEFERRED
  );

  CREATE TABLE participants (
    incidentId TEXT NOT NULL REFERENCES incidents(id),
    id TEXT NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    joinedAt INTEGER NOT NULL,
    leftAt INTEGER CHECK(leftAt >= joinedAt),
    PRIMARY KEY(incidentId, id)
  );

  CREATE TABLE incident_events (
    incidentId TEXT NOT NULL REFERENCES incidents(id),
    sequence INTEGER NOT NULL CHECK(sequence > 0),
    recordedAt INTEGER NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)),
    actorId TEXT GENERATED ALWAYS AS (json_extract(data, '$.actorId')) VIRTUAL,
    FOREIGN KEY(incidentId, actorId) REFERENCES participants(incidentId, id),
    PRIMARY KEY(incidentId, sequence)
  );

  CREATE TRIGGER events_no_edit BEFORE UPDATE ON incident_events
    BEGIN SELECT RAISE(ABORT, 'immutable event'); END;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON incident_events
    BEGIN SELECT RAISE(ABORT, 'immutable event'); END;
  CREATE TRIGGER closed_incident BEFORE UPDATE ON incidents
    WHEN OLD.endedAt IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'incident closed'); END;
  CREATE TRIGGER closed_events BEFORE INSERT ON incident_events
    WHEN (SELECT endedAt FROM incidents WHERE id = NEW.incidentId) IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'incident closed'); END;
  CREATE TRIGGER closed_join BEFORE INSERT ON participants
    WHEN (SELECT endedAt FROM incidents WHERE id = NEW.incidentId) IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'incident closed'); END;
  CREATE TRIGGER closed_members BEFORE UPDATE ON participants
    WHEN (SELECT endedAt FROM incidents WHERE id = OLD.incidentId) IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'incident closed'); END;

  PRAGMA user_version = 1;
`;

export const accessSchema = `
  CREATE TABLE incident_sessions (
    tokenHash TEXT PRIMARY KEY NOT NULL,
    incidentId TEXT NOT NULL,
    participantId TEXT NOT NULL,
    UNIQUE(incidentId, participantId),
    FOREIGN KEY(incidentId, participantId) REFERENCES participants(incidentId, id)
  );
  CREATE TABLE incident_invites (
    incidentId TEXT PRIMARY KEY REFERENCES incidents(id),
    tokenHash TEXT NOT NULL
  );
  PRAGMA user_version = 2;
`;
