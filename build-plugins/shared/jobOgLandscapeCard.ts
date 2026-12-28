export const JOB_OG_LANDSCAPE_WIDTH = 1200;
export const JOB_OG_LANDSCAPE_HEIGHT = 630;

interface LandscapeCard {
  kicker?: string;
  title: string;
  subtitle?: string;
  company: string | null;
  companyLogoDataUrl: string | null;
  city: string | null;
  salary: string | null;
  employmentLabel: string | null;
  photoKey: string;
  ctaSite?: string;
}

export function buildJobOgLandscapeCard(card: LandscapeCard) {
  const metadata = [card.city, card.salary, card.employmentLabel].filter(Boolean).join(' · ');
  return {
    type: 'div',
    props: {
      style: {
        display: 'flex', position: 'relative', overflow: 'hidden',
        width: JOB_OG_LANDSCAPE_WIDTH, height: JOB_OG_LANDSCAPE_HEIGHT,
        backgroundColor: '#071434', color: '#fff', fontFamily: 'Roboto',
      },
      children: [
        {
          type: 'img',
          props: {
            src: 'job-photo:' + card.photoKey,
            width: 520,
            height: JOB_OG_LANDSCAPE_HEIGHT,
            style: { position: 'absolute', right: 0, top: 0, objectFit: 'cover' },
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex', position: 'absolute', right: 0, top: 0,
              width: 520, height: JOB_OG_LANDSCAPE_HEIGHT,
              backgroundImage: 'linear-gradient(90deg, #071434 0%, rgba(7,20,52,0.12) 75%)',
            },
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
              width: 780, height: JOB_OG_LANDSCAPE_HEIGHT, padding: '52px 56px',
            },
            children: [
              {
                type: 'div',
                props: {
                  style: { display: 'flex', alignItems: 'center', color: '#ffdc70', fontSize: 26, fontWeight: 700 },
                  children: [
                    card.companyLogoDataUrl ? {
                      type: 'img',
                      props: {
                        src: card.companyLogoDataUrl, width: 58, height: 58,
                        style: { objectFit: 'contain', backgroundColor: '#fff', borderRadius: 8, marginRight: 18 },
                      },
                    } : null,
                    card.kicker ?? 'OFFERTE DI LAVORO',
                  ],
                },
              },
              {
                type: 'div',
                props: {
                  style: { display: 'flex', flexDirection: 'column' },
                  children: [
                    { type: 'div', props: { style: { fontSize: 54, fontWeight: 700, lineHeight: 1.06 }, children: card.title } },
                    {
                      type: 'div',
                      props: {
                        style: { fontSize: 30, marginTop: 18, color: '#d8e4fb' },
                        children: (card.company ?? card.subtitle ?? '').slice(0, 84),
                      },
                    },
                    {
                      type: 'div',
                      props: { style: { fontSize: 23, marginTop: 12, color: '#d8e4fb' }, children: metadata.slice(0, 92) },
                    },
                  ],
                },
              },
              {
                type: 'div',
                props: {
                  style: { fontSize: 26, fontWeight: 700, color: '#ffdc70' },
                  children: card.ctaSite ?? 'frontaliereticino.ch',
                },
              },
            ],
          },
        },
      ],
    },
  };
}
