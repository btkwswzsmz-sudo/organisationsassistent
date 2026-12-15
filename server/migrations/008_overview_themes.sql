-- 008: Etappe 3 des Umbaus – Farbwelten und Überwachung offener Aufgaben
ALTER TABLE user_settings
  ADD COLUMN theme text NOT NULL DEFAULT 'klar'
    CHECK (theme IN ('klar', 'morgenrot', 'wald', 'ozean', 'lavendel', 'sonne', 'nacht')),
  ADD COLUMN theme_background boolean NOT NULL DEFAULT true,
  ADD COLUMN open_limit smallint CHECK (open_limit IS NULL OR open_limit BETWEEN 1 AND 500);
