import { createClient } from "@neon/neon-js/supabase";

const neonBaseUrl = "https://ep-wandering-shape-b3m1t5am.c-4.ap-southeast-1.aws.neon.tech/neondb";
const client = createClient(neonBaseUrl, { auth: { allowAnonymous: true } });

window.neonClient = client;
