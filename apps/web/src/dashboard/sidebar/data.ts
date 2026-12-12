import HomeIcon from "./icons/HomeIcon.svelte";
import StatusIcon from "./icons/StatusIcon.svelte";
import CreditsIcon from "./icons/CreditsIcon.svelte";
import ArchivesIcon from "./icons/ArchivesIcon.svelte";
import SettingsIcon from "./icons/SettingsIcon.svelte";
import DatabaseIcon from "./icons/DatabaseIcon.svelte";
import DocumentationIcon from "./icons/DocumentationIcon.svelte";
import RolesIcon from "./icons/RolesIcon.svelte";
import OffersIcon from "./icons/OffersIcon.svelte";
import DashboardIcon from "./icons/DashboardIcon.svelte";
import ShoppingIcon from "./icons/ShoppingIcon.svelte";
import ChecklistIcon from "./icons/ChecklistIcon.svelte";
import ExpensesIcon from "./icons/ExpensesIcon.svelte";
import FederationIcon from "./icons/FederationIcon.svelte";
import MyHolonsIcon from "./icons/MyHolonsIcon.svelte";
import FlowIcon from "./icons/FlowIcon.svelte";
import LibraryIcon from "./icons/LibraryIcon.svelte";
import StockIcon from "./icons/StockIcon.svelte";
import DnaIcon from "./icons/DnaIcon.svelte";
import PurchasesIcon from "./icons/PurchasesIcon.svelte";
import VouchersIcon from "./icons/VouchersIcon.svelte";

import { extensionNav } from "$lib/extensions";

export const data = [
  {
    title: "Schedule",
    icon: CreditsIcon,
    link: "/calendar",
  },
  {
    title: "Tasks",
    icon: ArchivesIcon,
    link: "/tasks",
  },
  {
    title: "Expenses",
    icon: ExpensesIcon,
    link: "/expenses",
  },
  {
    title: "Roles",
    icon: RolesIcon,
    link: "/roles",
  },
  {
    title: "Offers & Needs",
    icon: OffersIcon,
    link: "/offers",
  },
  {
    title: "Shopping List",
    icon: ShoppingIcon,
    link: "/shopping",
  },
  {
    title: "Library",
    icon: LibraryIcon,
    link: "/library",
  },
  {
    title: "Stock",
    icon: StockIcon,
    link: "/stock",
  },
  {
    // Pool orders to reach a supplier's cheaper tiers (core/purchases).
    title: "Shared Purchases",
    icon: PurchasesIcon,
    link: "/purchases",
  },
  {
    // Issue, give, redeem and swap vouchers (core/vouchers).
    title: "Vouchers",
    icon: VouchersIcon,
    link: "/vouchers",
  },
  {
    title: "Checklists",
    icon: ChecklistIcon,
    link: "/checklists",
  },
  {
    title: "Status",
    icon: StatusIcon,
    link: "/status",
  },
  {
    title: "Federation",
    icon: FederationIcon,
    link: "/federation",
  },
  {
    title: "Value Flows",
    icon: FlowIcon,
    link: "/flows",
  },
  {
    // The holon's front page: its purpose, values and agreements, and how to join.
    title: "DNA",
    icon: DnaIcon,
    link: "/dna",
  },
  {
    title: "Settings",
    icon: SettingsIcon,
    link: "/settings",
  },
  {
    // The organization admin area (org edition only; core/edition gates it).
    title: "Admin",
    icon: MyHolonsIcon,
    link: "/admin",
  },
  {
    title: "Database",
    icon: DatabaseIcon,
    link: "/db",
  },
  {
    title: "Statistics",
    icon: DashboardIcon,
    link: "/statistics",
  },
  // {
  // 	title: 'Documentation',
  // 	icon: DocumentationIcon,
  // 	link: '/admin/documentation'
  // }
  // Pages this build was given from outside the repository
  // (HOLONS_VIEW_EXTENSIONS); none unless the deployment names some.
  ...extensionNav,
];
