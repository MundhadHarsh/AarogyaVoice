-- Provision VoiceReportingDB and dedicated application login on SQL Server 2022+
IF DB_ID('VoiceReportingDB') IS NULL
BEGIN
    CREATE DATABASE VoiceReportingDB;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = 'vr_app_user')
BEGIN
    CREATE LOGIN vr_app_user WITH PASSWORD = N'VoiceReport@2026!', CHECK_POLICY = OFF, DEFAULT_DATABASE = VoiceReportingDB;
END
GO

USE VoiceReportingDB;
GO

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = 'vr_app_user')
BEGIN
    CREATE USER vr_app_user FOR LOGIN vr_app_user;
    ALTER ROLE db_owner ADD MEMBER vr_app_user;
END
GO
