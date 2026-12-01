import {
  DashboardShell,
  type DashboardNavigationEntry,
} from "@/components/dashboard-shell/DashboardShell";
import { getAccessibleModules } from "@/lib/access-db";
import {
  buildDashboardNavigation,
  type DashboardNavItem,
} from "@/lib/admin-navigation";
import { auth } from "@/lib/auth";
import { knowledgeInboxAccess } from "@/modules/knowledge-inbox/access";
import { redirect } from "next/navigation";
import { signOutAction } from "./actions";
import { getDashboardUser } from '@/lib/dashboard-access';
import { canViewRoxyDashboard } from '@/lib/dashboard-policy';
import { sharedDashboardItems } from '@/lib/dashboard-navigation';
import { ProductDrafts } from '@/modules/kanban/ProductDrafts';
import { canReviewLosses } from '@/modules/loss-review/permissions';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const accessibleModules = await getAccessibleModules(session.user.id);
  const currentUser = await getDashboardUser();
  const dashboardItems = sharedDashboardItems(canViewRoxyDashboard(currentUser, process.env.ROXY_DASHBOARD_USER_ID), accessibleModules.some(module => module.slug === 'quote-tracker'), canReviewLosses(currentUser));
  const {
    primaryModules,
    leadIntakeItems,
    quoteTrackerItems,
    clientsItems,
    psGeneratorItems,
    workOrderItems,
    adminItems,
  } = buildDashboardNavigation(accessibleModules, {
    isAdmin: session.user.role === "admin",
    showWorkOrderNavigation: true,
  });
  const navigation: DashboardNavigationEntry[] = [
    ...navigationGroup('dashboard', 'Dashboard', dashboardItems, '/'),
    ...navigationGroup("lead-intake", "Lead Intake", leadIntakeItems),
    ...primaryModules
      .filter((module) => module.slug !== "leads")
      .map((module) => ({
        kind: "link" as const,
        id: module.id,
        label: module.name,
        href: `/${module.slug}`,
      })),
    ...navigationGroup("quote-tracker", "Quotes", quoteTrackerItems, "/quote-tracker"),
    ...navigationGroup("work-order", "Work Orders", workOrderItems),
    ...navigationGroup("clients", "Clients", clientsItems),
    ...navigationGroup("ps-generator", "PS Generator", psGeneratorItems),
    ...navigationGroup("admin", "Admin", adminItems, "/admin/administration"),
    ...(process.env.RG_BRAIN_INBOX_DATABASE_URL && knowledgeInboxAccess(session.user, process.env.RG_BRAIN_INBOX_RESPONDER_USER_IDS).respondent
      ? [{ kind: "link" as const, id: "knowledge-inbox", label: "Knowledge Inbox", href: "/knowledge-inbox" }]
      : []),
  ];

  return (
    <DashboardShell
      navigation={navigation}
      user={{ name: session.user.name, role: session.user.role }}
      signOutControl={
        <form action={signOutAction}>
          <button type="submit">Sign out</button>
        </form>
      }
    >
      <ProductDrafts key={session.user.id}>{children}</ProductDrafts>
    </DashboardShell>
  );
}

function navigationGroup(id: string, label: string, items: DashboardNavItem[], href?: string) {
  if (items.length === 0) return [];

  return [{ kind: "group" as const, id, label, href, items }];
}
