// Datos del proyecto en Supabase (Project Settings > API Keys).
// La clave "anon" / "publishable" es pública por diseño: la seguridad la dan las reglas de supabase/schema.sql.
// NUNCA pongas aquí la clave "service_role" / "secret".
export const SUPABASE_URL = 'https://wynvxfdluhwfrrkvaohe.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Ind5bnZ4ZmRsdWh3ZnJya3Zhb2hlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQzMzI2NDAsImV4cCI6MjEwOTkwODY0MH0.5TfBsTWEfJRFLzATPYPmfuN4LSQEcoqNLLi0ociR860';
// true cuando la función enviar-acceso esté instalada (ver README.md). Con false, el correo se envía a mano.
export const CORREO_ACTIVO = true;
