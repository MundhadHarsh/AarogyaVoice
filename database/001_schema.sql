-- Voice-First AI Clinical Reporting Platform
-- Microsoft SQL Server 2022+ Schema
-- Pure T-SQL with explicit constraints, foreign keys, and indexes

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.AuditLogs', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.AuditLogs (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        UserId INT NULL,
        Action NVARCHAR(100) NOT NULL,
        EntityType NVARCHAR(60) NOT NULL,
        EntityId NVARCHAR(100) NULL,
        DetailsJson NVARCHAR(MAX) NULL,
        IpAddress NVARCHAR(64) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_AuditLogs_CreatedAt DEFAULT SYSUTCDATETIME()
    );
END
GO

IF OBJECT_ID('dbo.Users', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Users (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        Email NVARCHAR(255) NOT NULL CONSTRAINT UQ_Users_Email UNIQUE,
        PasswordHash NVARCHAR(255) NOT NULL,
        FullName NVARCHAR(200) NOT NULL,
        Role NVARCHAR(30) NOT NULL CONSTRAINT CK_Users_Role CHECK (Role IN ('Admin', 'Radiologist', 'Pathologist')),
        RegistrationNo NVARCHAR(100) NULL,
        Qualification NVARCHAR(200) NULL,
        SignaturePath NVARCHAR(500) NULL,
        IsActive BIT NOT NULL CONSTRAINT DF_Users_IsActive DEFAULT 1,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Users_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Users_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
END
GO

IF OBJECT_ID('dbo.Patients', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Patients (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        PatientCode NVARCHAR(40) NOT NULL CONSTRAINT UQ_Patients_PatientCode UNIQUE,
        FullName NVARCHAR(200) NOT NULL,
        AgeYears INT NULL CONSTRAINT CK_Patients_AgeYears CHECK (AgeYears IS NULL OR (AgeYears >= 0 AND AgeYears <= 130)),
        DateOfBirth DATE NULL,
        Sex NVARCHAR(20) NULL CONSTRAINT CK_Patients_Sex CHECK (Sex IS NULL OR Sex IN ('Male', 'Female', 'Other')),
        Phone NVARCHAR(30) NULL,
        Address NVARCHAR(500) NULL,
        ReferringDoctor NVARCHAR(200) NULL,
        ClinicalHistory NVARCHAR(MAX) NULL,
        UnknownFieldsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Patients_UnknownFields DEFAULT '[]',
        CreatedByUserId INT NOT NULL CONSTRAINT FK_Patients_CreatedBy FOREIGN KEY REFERENCES dbo.Users(Id),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Patients_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Patients_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_Patients_FullName ON dbo.Patients(FullName);
    CREATE INDEX IX_Patients_CreatedAt ON dbo.Patients(CreatedAt DESC);
END
GO

IF OBJECT_ID('dbo.Examinations', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Examinations (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        ExamCode NVARCHAR(40) NOT NULL CONSTRAINT UQ_Examinations_ExamCode UNIQUE,
        PatientId INT NOT NULL CONSTRAINT FK_Examinations_Patient FOREIGN KEY REFERENCES dbo.Patients(Id),
        Specialty NVARCHAR(30) NOT NULL CONSTRAINT CK_Examinations_Specialty CHECK (Specialty IN ('Radiology', 'Pathology')),
        ExaminationType NVARCHAR(200) NOT NULL,
        Modality NVARCHAR(40) NOT NULL CONSTRAINT CK_Examinations_Modality CHECK (Modality IN ('CT', 'MRI', 'X-ray', 'Ultrasound', 'Histopathology', 'Cytology', 'Biopsy')),
        BodyPartOrSpecimen NVARCHAR(200) NOT NULL,
        ExaminationDate DATETIME2(3) NOT NULL CONSTRAINT DF_Examinations_ExamDate DEFAULT SYSUTCDATETIME(),
        ReferringDoctor NVARCHAR(200) NULL,
        ClinicalIndication NVARCHAR(MAX) NULL,
        Status NVARCHAR(30) NOT NULL CONSTRAINT CK_Examinations_Status CHECK (Status IN ('Scheduled', 'InProgress', 'Completed')) CONSTRAINT DF_Examinations_Status DEFAULT 'InProgress',
        AssignedSpecialistId INT NOT NULL CONSTRAINT FK_Examinations_Specialist FOREIGN KEY REFERENCES dbo.Users(Id),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Examinations_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Examinations_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_Examinations_PatientId ON dbo.Examinations(PatientId);
    CREATE INDEX IX_Examinations_ExamDate ON dbo.Examinations(ExaminationDate DESC);
END
GO

IF OBJECT_ID('dbo.VoiceSessions', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.VoiceSessions (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        SessionToken UNIQUEIDENTIFIER NOT NULL CONSTRAINT UQ_VoiceSessions_Token UNIQUE DEFAULT NEWID(),
        UserId INT NOT NULL CONSTRAINT FK_VoiceSessions_User FOREIGN KEY REFERENCES dbo.Users(Id),
        PatientId INT NULL CONSTRAINT FK_VoiceSessions_Patient FOREIGN KEY REFERENCES dbo.Patients(Id),
        ExaminationId INT NULL CONSTRAINT FK_VoiceSessions_Exam FOREIGN KEY REFERENCES dbo.Examinations(Id),
        CurrentStage NVARCHAR(40) NOT NULL CONSTRAINT CK_VoiceSessions_Stage CHECK (
            CurrentStage IN ('IDLE', 'PATIENT_REGISTRATION', 'AWAITING_PATIENT_CONFIRMATION', 'EXAMINATION_SETUP', 'DICTATING_FINDINGS', 'REPORT_REVIEW', 'APPROVED')
        ),
        ActiveField NVARCHAR(60) NULL,
        DraftPatientJson NVARCHAR(MAX) NULL,
        DraftExamJson NVARCHAR(MAX) NULL,
        CommandHistoryJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_VoiceSessions_Cmds DEFAULT '[]',
        Status NVARCHAR(20) NOT NULL CONSTRAINT CK_VoiceSessions_Status CHECK (Status IN ('Active', 'Paused', 'Completed', 'Reset')) CONSTRAINT DF_VoiceSessions_Status DEFAULT 'Active',
        StartedAt DATETIME2(3) NOT NULL CONSTRAINT DF_VoiceSessions_StartedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_VoiceSessions_UpdatedAt DEFAULT SYSUTCDATETIME(),
        EndedAt DATETIME2(3) NULL
    );
    CREATE INDEX IX_VoiceSessions_UserId_Status ON dbo.VoiceSessions(UserId, Status);
END
GO

IF OBJECT_ID('dbo.Recordings', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Recordings (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        VoiceSessionId INT NOT NULL CONSTRAINT FK_Recordings_Session FOREIGN KEY REFERENCES dbo.VoiceSessions(Id),
        PatientId INT NULL CONSTRAINT FK_Recordings_Patient FOREIGN KEY REFERENCES dbo.Patients(Id),
        ExaminationId INT NULL CONSTRAINT FK_Recordings_Exam FOREIGN KEY REFERENCES dbo.Examinations(Id),
        ChunkIndex INT NOT NULL CONSTRAINT DF_Recordings_ChunkIndex DEFAULT 0,
        Phase NVARCHAR(30) NOT NULL CONSTRAINT CK_Recordings_Phase CHECK (Phase IN ('registration', 'dictation', 'command')),
        FilePath NVARCHAR(500) NOT NULL,
        MimeType NVARCHAR(100) NOT NULL,
        FileSizeBytes BIGINT NOT NULL,
        DurationMs INT NULL,
        TranscriptionStatus NVARCHAR(30) NOT NULL CONSTRAINT CK_Recordings_TxStatus CHECK (TranscriptionStatus IN ('Pending', 'Completed', 'Failed', 'Demo')),
        ErrorMessage NVARCHAR(MAX) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Recordings_CreatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_Recordings_VoiceSessionId ON dbo.Recordings(VoiceSessionId, ChunkIndex);
END
GO

IF OBJECT_ID('dbo.Transcripts', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Transcripts (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        VoiceSessionId INT NOT NULL CONSTRAINT FK_Transcripts_Session FOREIGN KEY REFERENCES dbo.VoiceSessions(Id),
        RecordingId INT NULL CONSTRAINT FK_Transcripts_Recording FOREIGN KEY REFERENCES dbo.Recordings(Id),
        ExaminationId INT NULL CONSTRAINT FK_Transcripts_Exam FOREIGN KEY REFERENCES dbo.Examinations(Id),
        OriginalTranscript NVARCHAR(MAX) NOT NULL,
        CorrectedTranscript NVARCHAR(MAX) NOT NULL,
        DetectedCommandsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Transcripts_Cmds DEFAULT '[]',
        ModelUsed NVARCHAR(100) NOT NULL,
        IsDemo BIT NOT NULL CONSTRAINT DF_Transcripts_IsDemo DEFAULT 0,
        CreatedByUserId INT NOT NULL CONSTRAINT FK_Transcripts_User FOREIGN KEY REFERENCES dbo.Users(Id),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Transcripts_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Transcripts_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_Transcripts_SessionId ON dbo.Transcripts(VoiceSessionId);
END
GO

IF OBJECT_ID('dbo.PDFTemplates', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.PDFTemplates (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        Name NVARCHAR(150) NOT NULL,
        LayoutType NVARCHAR(30) NOT NULL CONSTRAINT CK_PDFTemplates_Layout CHECK (LayoutType IN ('Standard', 'Detailed', 'Compact', 'Letterhead')),
        CentreName NVARCHAR(200) NOT NULL,
        CentreAddress NVARCHAR(500) NULL,
        CentrePhone NVARCHAR(100) NULL,
        RegistrationDetails NVARCHAR(300) NULL,
        HeaderText NVARCHAR(500) NULL,
        FooterText NVARCHAR(500) NULL,
        LogoPath NVARCHAR(500) NULL,
        SignatureLabel NVARCHAR(200) NULL,
        IncludeSectionsJson NVARCHAR(MAX) NOT NULL,
        IsDefault BIT NOT NULL CONSTRAINT DF_PDFTemplates_IsDefault DEFAULT 0,
        CreatedByUserId INT NULL CONSTRAINT FK_PDFTemplates_User FOREIGN KEY REFERENCES dbo.Users(Id),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_PDFTemplates_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_PDFTemplates_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
END
GO

IF OBJECT_ID('dbo.Reports', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Reports (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        ReportCode NVARCHAR(40) NOT NULL CONSTRAINT UQ_Reports_ReportCode UNIQUE,
        PatientId INT NOT NULL CONSTRAINT FK_Reports_Patient FOREIGN KEY REFERENCES dbo.Patients(Id),
        ExaminationId INT NOT NULL CONSTRAINT FK_Reports_Exam FOREIGN KEY REFERENCES dbo.Examinations(Id),
        TranscriptId INT NULL CONSTRAINT FK_Reports_Transcript FOREIGN KEY REFERENCES dbo.Transcripts(Id),
        PDFTemplateId INT NULL CONSTRAINT FK_Reports_PDFTemplate FOREIGN KEY REFERENCES dbo.PDFTemplates(Id),
        Specialty NVARCHAR(30) NOT NULL CONSTRAINT CK_Reports_Specialty CHECK (Specialty IN ('Radiology', 'Pathology')),
        Status NVARCHAR(30) NOT NULL CONSTRAINT CK_Reports_Status CHECK (Status IN ('Draft', 'PendingReview', 'Approved')) CONSTRAINT DF_Reports_Status DEFAULT 'PendingReview',
        StructuredContentJson NVARCHAR(MAX) NOT NULL,
        ValidationWarningsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Reports_Warnings DEFAULT '[]',
        CurrentVersion INT NOT NULL CONSTRAINT DF_Reports_Version DEFAULT 1,
        CreatedByUserId INT NOT NULL CONSTRAINT FK_Reports_CreatedBy FOREIGN KEY REFERENCES dbo.Users(Id),
        ApprovedByUserId INT NULL CONSTRAINT FK_Reports_ApprovedBy FOREIGN KEY REFERENCES dbo.Users(Id),
        ApprovedAt DATETIME2(3) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Reports_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Reports_UpdatedAt DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_Reports_PatientId ON dbo.Reports(PatientId);
    CREATE INDEX IX_Reports_ExamId ON dbo.Reports(ExaminationId);
    CREATE INDEX IX_Reports_Status ON dbo.Reports(Status);
    CREATE INDEX IX_Reports_CreatedAt ON dbo.Reports(CreatedAt DESC);
END
GO

IF OBJECT_ID('dbo.ReportVersions', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ReportVersions (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        ReportId INT NOT NULL CONSTRAINT FK_ReportVersions_Report FOREIGN KEY REFERENCES dbo.Reports(Id),
        VersionNumber INT NOT NULL,
        StatusAtVersion NVARCHAR(30) NOT NULL,
        StructuredContentJson NVARCHAR(MAX) NOT NULL,
        CorrectedTranscript NVARCHAR(MAX) NULL,
        ValidationWarningsJson NVARCHAR(MAX) NULL,
        ChangeNote NVARCHAR(500) NULL,
        CreatedByUserId INT NOT NULL CONSTRAINT FK_ReportVersions_User FOREIGN KEY REFERENCES dbo.Users(Id),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ReportVersions_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT UQ_ReportVersions_Report_Version UNIQUE (ReportId, VersionNumber)
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_AuditLogs_User'
)
BEGIN
    ALTER TABLE dbo.AuditLogs
    ADD CONSTRAINT FK_AuditLogs_User FOREIGN KEY (UserId) REFERENCES dbo.Users(Id);
    CREATE INDEX IX_AuditLogs_CreatedAt ON dbo.AuditLogs(CreatedAt DESC);
    CREATE INDEX IX_AuditLogs_Entity ON dbo.AuditLogs(EntityType, EntityId);
END
GO
