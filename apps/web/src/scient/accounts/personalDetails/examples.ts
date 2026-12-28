/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
// A task is one fixed role, recipient and purpose. No identity or permission comes from a login.
export const profiles = {
  university: "mira@north.example",
  personal: "mira@mail.example",
} as const;
export type Profile = keyof typeof profiles;

export const tasks = {
  conference: {
    title: "Conference registration",
    role: "Speaker",
    recipient: "forum.example",
    request: "Register me for the Tidewater Forum. Use my university email.",
    fields: ["Name", "Email", "Affiliation", "Phone", "Receipt email"],
  },
  billing: {
    title: "Conference billing",
    role: "Purchaser",
    recipient: "forum.example",
    request: "Send the receipt to finance and use the office address.",
    fields: ["Email", "Address", "Cost centre", "Phone"],
  },
  paper: {
    title: "Paper correspondence",
    role: "Author",
    recipient: "journal.example",
    request: "Prepare the author details for my paper. Use my publishing name.",
    fields: ["Name", "Email", "Affiliation", "Phone"],
  },
  campus: {
    title: "Campus access",
    role: "Student",
    recipient: "campus.example",
    request: "Prepare my campus access form. The portal asks for an ID but doesn’t say which one.",
    fields: ["Name", "Email", "ID"],
  },
  travel: {
    title: "Travel booking",
    role: "Traveller",
    recipient: "travel.example",
    request: "Prepare my travel form. I’ll decide whether to include my ID.",
    fields: ["Name", "Email", "Phone", "Address", "Government ID"],
  },
} as const;
export type Task = keyof typeof tasks;
export type Field = (typeof tasks)[Task]["fields"][number];

export interface Detail {
  readonly id: string;
  readonly field: Field;
  readonly label: string;
  readonly samples: readonly [string, ...string[]];
  readonly uses: readonly Task[];
  // Receipt choices can reuse a contact without making it a correspondence suggestion.
  readonly receipts?: readonly Task[];
}

export const examples: readonly Detail[] = [
  {
    id: "full",
    field: "Name",
    label: "Full name",
    samples: ["Mira Vale", "Mira J. Vale"],
    uses: ["conference", "travel", "campus"],
  },
  {
    id: "byline",
    field: "Name",
    label: "Publishing name",
    samples: ["M. J. Vale", "Mira J. Vale"],
    uses: ["paper"],
  },
  {
    id: "north",
    field: "Email",
    label: "North University",
    samples: ["mira@north.example", "m.vale@north.example"],
    uses: ["conference", "paper", "campus"],
  },
  {
    id: "bay",
    field: "Email",
    label: "Bay University",
    samples: ["mira@bay.example", "m.vale@bay.example"],
    uses: ["conference", "paper"],
  },
  {
    id: "finance",
    field: "Email",
    label: "Finance",
    samples: ["receipts@lab.example", "grants@lab.example"],
    receipts: ["conference"],
    uses: ["billing"],
  },
  {
    id: "personal",
    field: "Email",
    label: "Personal",
    samples: ["mira@mail.example", "vale@mail.example"],
    receipts: ["conference"],
    uses: ["travel"],
  },
  {
    id: "mobile",
    field: "Phone",
    label: "Mobile",
    samples: ["+1 202 555 0116", "+1 202 555 0147"],
    uses: ["conference", "billing", "paper", "travel"],
  },
  {
    id: "lab",
    field: "Affiliation",
    label: "Research lab",
    samples: ["Tidepool Lab", "Coastal Studies Lab"],
    uses: ["conference", "paper"],
  },
  {
    id: "office",
    field: "Address",
    label: "Office",
    samples: ["8 Reef Lane, Northport", "2 Pier Lane, Northport"],
    uses: ["billing"],
  },
  {
    id: "home",
    field: "Address",
    label: "Home",
    samples: ["14 Drift Lane, Bayhaven", "6 Dune Walk, Bayhaven"],
    uses: ["travel"],
  },
  {
    id: "cost",
    field: "Cost centre",
    label: "Custom field",
    samples: ["Ocean survey 04", "Field trip 12"],
    uses: ["billing"],
  },
  {
    id: "id",
    field: "Government ID",
    label: "National",
    samples: ["Private entry"],
    uses: ["travel", "campus"],
  },
  {
    id: "student",
    field: "ID",
    label: "Student",
    samples: ["Private entry"],
    uses: ["campus"],
  },
];

export const isPrivate = (field: Field) => field === "ID" || field === "Government ID";
