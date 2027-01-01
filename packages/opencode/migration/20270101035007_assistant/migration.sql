CREATE TABLE `assistant_event` (
	`id` text PRIMARY KEY,
	`assistant_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`session_id` text,
	`message_id` text,
	`data` text NOT NULL,
	`time_created` integer NOT NULL,
	CONSTRAINT `fk_assistant_event_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `assistant_session` (
	`id` text PRIMARY KEY,
	`assistant_id` text NOT NULL,
	`session_id` text,
	`generation` integer NOT NULL,
	`binding` text NOT NULL,
	`start_reason` text NOT NULL,
	`end_reason` text,
	`time_started` integer NOT NULL,
	`time_ended` integer,
	CONSTRAINT `fk_assistant_session_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_assistant_session_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `assistant` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`avatar` text,
	`is_primary` integer NOT NULL,
	`directory` text NOT NULL,
	`brain` text,
	`work` text,
	`standing_instructions` text NOT NULL,
	`settings` text NOT NULL,
	`current_session_id` text,
	`generation` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	CONSTRAINT `fk_assistant_current_session_id_session_id_fk` FOREIGN KEY (`current_session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `assistant_work` (
	`id` text PRIMARY KEY,
	`assistant_id` text NOT NULL,
	`kind` text NOT NULL,
	`directory` text NOT NULL,
	`session_id` text,
	`task` text NOT NULL,
	`status` text NOT NULL,
	`source` text NOT NULL,
	`source_session_id` text,
	`idempotency_key` text,
	`result` text,
	`error` text,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	CONSTRAINT `fk_assistant_work_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_assistant_work_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_assistant_work_source_session_id_session_id_fk` FOREIGN KEY (`source_session_id`) REFERENCES `session`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_event_seq_idx` ON `assistant_event` (`assistant_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_session_generation_idx` ON `assistant_session` (`assistant_id`,`generation`);--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_primary_idx` ON `assistant` (`is_primary`) WHERE "assistant"."is_primary" = 1 and "assistant"."archived_at" is null;--> statement-breakpoint
CREATE INDEX `assistant_current_session_id_idx` ON `assistant` (`current_session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_work_idempotency_key_idx` ON `assistant_work` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `assistant_work_assistant_id_idx` ON `assistant_work` (`assistant_id`);