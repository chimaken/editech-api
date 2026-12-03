-- Add explicit DELETED state to UserStatus enum to separate deleted accounts from admin-suspended accounts
ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'DELETED';
