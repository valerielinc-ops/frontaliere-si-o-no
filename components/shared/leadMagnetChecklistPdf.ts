/** PDF delle checklist di LeadMagnetCTA: impaginazione qui, testi in `leadMagnetChecklists.ts`. */
import type { jsPDF } from 'jspdf';
import type { LeadMagnetVariant } from '@/components/shared/LeadMagnetCTA';
import { buildChecklist, type Checklist, type ChecklistLocale } from '@/components/shared/leadMagnetChecklists';

interface PdfLabels {
 updated: string;
 tagline: string;
 nextSteps: string;
 ctaTitle: string;
 ctaText: string;
 disclaimer: string;
}

const LABELS: Record<ChecklistLocale, PdfLabels> = {
 it: {
  updated: 'Aggiornato:',
  tagline: 'calcolatori, guide e offerte di lavoro per frontalieri',
  nextSteps: 'Prossimi passi',
  ctaTitle: 'Su frontaliereticino.ch trovi calcolatori e guide gratuiti',
  ctaText: 'Stipendio netto, dichiarazione dei redditi, cassa malati e pensione.',
  disclaimer: 'Guida gratuita, non è una consulenza fiscale o legale',
 },
 en: {
  updated: 'Updated:',
  tagline: 'calculators, guides and jobs for cross-border workers',
  nextSteps: 'Next steps',
  ctaTitle: 'Find free calculators and guides on frontaliereticino.ch',
  ctaText: 'Net salary, tax returns, health insurance and pensions.',
  disclaimer: 'Free guide, not tax or legal advice',
 },
 de: {
  updated: 'Stand:',
  tagline: 'Rechner, Leitfäden und Stellen für Grenzgänger',
  nextSteps: 'Nächste Schritte',
  ctaTitle: 'Auf frontaliereticino.ch finden Sie kostenlose Rechner und Leitfäden',
  ctaText: 'Nettolohn, Steuererklärung, Krankenversicherung und Rente.',
  disclaimer: 'Kostenloser Leitfaden, keine Steuer- oder Rechtsberatung',
 },
 fr: {
  updated: 'Mis à jour :',
  tagline: "calculateurs, guides et offres d'emploi pour frontaliers",
  nextSteps: 'Prochaines étapes',
  ctaTitle: 'Calculateurs et guides gratuits sur frontaliereticino.ch',
  ctaText: 'Salaire net, déclaration de revenus, assurance maladie et retraite.',
  disclaimer: 'Guide gratuit, ne constitue pas un conseil fiscal ou juridique',
 },
};

export function toChecklistLocale(locale: string): ChecklistLocale {
 return locale === 'en' || locale === 'de' || locale === 'fr' ? locale : 'it';
}

/** Disegna la checklist su un documento vuoto. */
export function renderChecklist(doc: jsPDF, content: Checklist, locale: ChecklistLocale, now: Date = new Date()): void {
 const labels = LABELS[locale];
 const pageWidth = doc.internal.pageSize.getWidth();
 const pageHeight = doc.internal.pageSize.getHeight();
 const margin = 20;
 const contentWidth = pageWidth - margin * 2;
 const footerHeight = 20;
 const maxY = pageHeight - footerHeight - 5;
 let y = 0;

 const ensureSpace = (needed: number) => {
  if (y + needed > maxY) {
   doc.addPage();
   y = 25;
  }
 };

 // ── Header ──
 doc.setFillColor(30, 41, 59); // slate-800
 doc.rect(0, 0, pageWidth, 48, 'F');
 doc.setFillColor(79, 70, 229); // stripe-600
 doc.rect(0, 48, pageWidth, 3, 'F');

 doc.setTextColor(255, 255, 255);
 doc.setFontSize(20);
 doc.setFont('helvetica', 'bold');
 doc.text(doc.splitTextToSize(content.title, contentWidth), margin, 20);
 doc.setFontSize(11);
 doc.setFont('helvetica', 'normal');
 doc.text(content.subtitle, margin, 36);

 // Date stamp
 doc.setFontSize(8);
 const month = now.toLocaleDateString(`${locale}-CH`, { year: 'numeric', month: 'long' });
 doc.text(`${labels.updated} ${month}`, pageWidth - margin, 44, { align: 'right' });
 y = 60;

 doc.setTextColor(100, 116, 139); // slate-500
 doc.text(`frontaliereticino.ch: ${labels.tagline}`, margin, y);
 y += 12;

 // ── Sections ──
 for (const section of content.sections) {
  ensureSpace(25);
  doc.setFillColor(241, 245, 249); // slate-100
  doc.roundedRect(margin - 2, y - 5, contentWidth + 4, 10, 2, 2, 'F');
  doc.setTextColor(30, 41, 59); // slate-800
  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.text(section.heading, margin, y + 2);
  y += 14;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  for (const item of section.items) {
   const lines: string[] = doc.splitTextToSize(item, contentWidth - 10);
   ensureSpace(lines.length * 5 + 3);
   doc.setDrawColor(148, 163, 184); // slate-400
   doc.setLineWidth(0.4);
   doc.rect(margin, y - 3, 4, 4);
   doc.setTextColor(51, 65, 85); // slate-700
   doc.text(lines, margin + 8, y);
   y += lines.length * 5 + 3;
  }
  y += 6;
 }

 // ── Next steps ──
 ensureSpace(20 + content.nextSteps.length * 8);
 doc.setDrawColor(79, 70, 229); // stripe-600
 doc.setLineWidth(0.5);
 doc.line(margin, y - 2, pageWidth - margin, y - 2);
 y += 6;
 doc.setFillColor(238, 242, 255); // stripe-50
 doc.roundedRect(margin - 2, y - 5, contentWidth + 4, 10, 2, 2, 'F');
 doc.setTextColor(67, 56, 202); // stripe-700
 doc.setFontSize(12);
 doc.setFont('helvetica', 'bold');
 doc.text(labels.nextSteps, margin, y + 2);
 y += 14;
 doc.setFont('helvetica', 'normal');
 content.nextSteps.forEach((step, i) => {
  doc.setFillColor(79, 70, 229); // stripe-600
  doc.circle(margin + 2, y - 1, 3, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(8);
  doc.text(`${i + 1}`, margin + 2, y, { align: 'center' });
  doc.setTextColor(51, 65, 85);
  doc.setFontSize(10);
  const lines: string[] = doc.splitTextToSize(step, contentWidth - 14);
  doc.text(lines, margin + 10, y);
  y += lines.length * 5 + 3;
 });

 // ── CTA at the end ──
 ensureSpace(25);
 y += 5;
 doc.setFillColor(238, 242, 255); // stripe-50
 doc.setDrawColor(79, 70, 229);
 doc.setLineWidth(0.5);
 doc.roundedRect(margin - 2, y - 5, contentWidth + 4, 18, 3, 3, 'FD');
 doc.setTextColor(67, 56, 202);
 doc.setFontSize(10);
 doc.setFont('helvetica', 'bold');
 doc.text(labels.ctaTitle, margin + 4, y + 3);
 doc.setFont('helvetica', 'normal');
 doc.setFontSize(9);
 doc.setTextColor(100, 116, 139);
 doc.text(labels.ctaText, margin + 4, y + 10);

 // ── Footer on all pages ──
 const pageCount = doc.getNumberOfPages();
 for (let i = 1; i <= pageCount; i++) {
  doc.setPage(i);
  doc.setFillColor(241, 245, 249);
  doc.rect(0, pageHeight - footerHeight, pageWidth, footerHeight, 'F');
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(0, pageHeight - footerHeight, pageWidth, pageHeight - footerHeight);
  doc.setTextColor(100, 116, 139);
  doc.setFontSize(8);
  doc.text(`© ${now.getFullYear()} Frontaliere Ticino | ${labels.disclaimer}`, margin, pageHeight - 8);
  doc.text(`${i}/${pageCount}`, pageWidth - margin, pageHeight - 8, { align: 'right' });
 }
}

/** Prepara la checklist nella lingua della pagina e avvia il download. */
export async function downloadChecklistPdf(variant: LeadMagnetVariant, locale: string): Promise<void> {
 const { default: JsPDF } = await import('jspdf');
 const pdfLocale = toChecklistLocale(locale);
 const doc = new JsPDF();
 renderChecklist(doc, buildChecklist(variant, pdfLocale), pdfLocale);
 doc.save(`frontaliere-${variant.replace(/_/g, '-')}-${pdfLocale}.pdf`);
}
