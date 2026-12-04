ALTER TABLE `workspaces` ADD `local_file_read_policy` enum('deny','approval','allow') DEFAULT 'deny' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `local_file_write_policy` enum('deny','approval','allow') DEFAULT 'deny' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `local_git_read_policy` enum('deny','approval','allow') DEFAULT 'deny' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `local_git_write_policy` enum('deny','approval','allow') DEFAULT 'deny' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `local_command_execution_policy` enum('deny','approval','allow') DEFAULT 'deny' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `local_read`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `local_write`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `local_file_policy`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `local_git_policy`;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `local_command_policy`;