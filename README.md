# AarogyaVoice — Voice-First AI Clinical Reporting Platform

End-to-end clinical reporting platform for Indian diagnostic centres, enabling **100% voice-controlled patient registration**, **chunked audio dictation via Gemini 3.5 Transcribe**, **structured Radiology & Pathology report generation via Gemini API**, **clinical safety validation**, **SQL Server 2022+ persistence (`mssql`, zero ORM)**, and **server-side A4 PDF generation (PDFKit)**.

## Stack
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, native `<dialog>` & accessible clinical SaaS UI.
- **Backend**: Node.js, Express, TypeScript, JWT in HTTP-only cookies, `bcryptjs`, `multer`, `pdfkit`, `@google/genai`.
- **Database**: Microsoft SQL Server 2022+ (`mssql` driver with parameterized queries and explicit SQL transactions).
- **AI**:
  - Speech Recognition: `gemini-3.5-transcribe` (via backend chunked `MediaRecorder` upload).
  - Clinical Structuring: `gemini-4-hydrogen` with JSON schema enforcement.
  - **Demo Mode**: Clearly labelled banner and simulator automatically activate when `GEMINI_API_KEY` is not set.

## Database & Environment Setup

1. Copy `.env.example` to `backend/.env` and configure your SQL Server and Gemini API key:
   ```bash
   cp .env.example backend/.env
   ```
   > Keep `GEMINI_API_KEY` only in `backend/.env`. Never expose it in frontend code.

2. Provision SQL Server 2022+ (`VoiceReportingDB` + schema):
   ```powershell
   sqlcmd -S localhost -E -i database\000_create_db_and_login.sql
   sqlcmd -S localhost -U vr_app_user -P "VoiceReport@2026!" -d VoiceReportingDB -i database\001_schema.sql
   ```
   *(Optionally run `database\002_seed.sql` for standalone SQL template seeding, or run the TypeScript seed below which also creates bcrypt-hashed clinician accounts.)*

3. Install dependencies and seed demo clinicians & clinical records:
   ```powershell
   cd backend && npm install && npm run db:seed
   cd ..\frontend && npm install
   ```

## Running the Application

Start backend (`http://localhost:4000`) and frontend (`http://localhost:5173`):
```powershell
npm run dev:backend
npm run dev:frontend
```

### Default Seeded Clinician Accounts (Password: `Password123!`)
| Role | Email | Clinician |
|---|---|---|
| **Radiologist** | `radiologist@aarogyadiagnostics.in` | Dr. Ananya Kulkarni |
| **Pathologist** | `pathologist@aarogyadiagnostics.in` | Dr. Rajeshwar Nair |
| **Admin** | `admin@aarogyadiagnostics.in` | Dr. Vikram Deshmukh |

## Supported Voice Commands
- `New Patient` — Resets workspace cleanly without mixing previous patient data.
- `Patient Name: [name]` / `patient name is Harsh Mundhada`
- `Patient Age: [age]` / `age is 45 years`
- `Patient DOB: [date]` / `date of birth is 1980-05-12`
- `Patient Sex: [sex]` / `sex is Male`
- `Patient Address: [address]`
- `Referring Doctor: [name]`
- `Clinical History: [details]`
- `Don't Know` — Explicitly stores `SQL NULL` (distinct from empty) for the currently requested field.
- `Change Patient Age to 46` (or any field)
- `Save Patient` → Read-back confirmation → `Confirm`
- `Start Report` (e.g. `Start Report CT Thorax`, `Start Report Histopathology Biopsy`)
- `Save Report` — Stops dictation, transcribes, generates structured JSON, runs validation checks, and saves as `PendingReview` (never auto-approves).

## Running Automated Tests
```powershell
npm test
```
Tests cover the voice command state machine, clinical dictation isolation, SQL `NULL` vs empty handling, duplicate patient conflict (`409`), simulated transcription failure preservation, full end-to-end HTTP + SQL Server workflow, specialist approval, and A4 `%PDF-` export.
