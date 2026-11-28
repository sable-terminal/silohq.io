// Countries as screening compares them (D307): ISO 3166-1 alpha-2 codes, from a code (alpha-2 or
// alpha-3), the English short name, or a common alternative ("Russia", "Russian Federation", "RU"
// and "RUS" are one country; so are "Iran" and "Islamic Republic of Iran", "North Korea" and
// "DPRK"). Nationality adjectives that lists use are held too ("Russian", "Iranian"). Pure.

import { foldLatin } from './nameText.util.ts';

/** alpha-2, alpha-3, English short name, then alternatives and adjectives. */
const COUNTRIES: readonly (readonly string[])[] = [
  ['AF', 'AFG', 'Afghanistan', 'Afghan'], ['AL', 'ALB', 'Albania', 'Albanian'], ['DZ', 'DZA', 'Algeria', 'Algerian'], ['AD', 'AND', 'Andorra'],
  ['AO', 'AGO', 'Angola', 'Angolan'], ['AG', 'ATG', 'Antigua and Barbuda'], ['AR', 'ARG', 'Argentina', 'Argentine', 'Argentinian'],
  ['AM', 'ARM', 'Armenia', 'Armenian'], ['AU', 'AUS', 'Australia', 'Australian'], ['AT', 'AUT', 'Austria', 'Austrian'],
  ['AZ', 'AZE', 'Azerbaijan', 'Azerbaijani'], ['BS', 'BHS', 'Bahamas', 'The Bahamas'], ['BH', 'BHR', 'Bahrain', 'Bahraini'],
  ['BD', 'BGD', 'Bangladesh', 'Bangladeshi'], ['BB', 'BRB', 'Barbados'], ['BY', 'BLR', 'Belarus', 'Belarusian', 'Byelorussia', 'Belorussia'],
  ['BE', 'BEL', 'Belgium', 'Belgian'], ['BZ', 'BLZ', 'Belize'], ['BJ', 'BEN', 'Benin'], ['BT', 'BTN', 'Bhutan'],
  ['BO', 'BOL', 'Bolivia', 'Plurinational State of Bolivia', 'Bolivian'], ['BA', 'BIH', 'Bosnia and Herzegovina', 'Bosnia', 'Bosnian'],
  ['BW', 'BWA', 'Botswana'], ['BR', 'BRA', 'Brazil', 'Brazilian'], ['BN', 'BRN', 'Brunei', 'Brunei Darussalam'], ['BG', 'BGR', 'Bulgaria', 'Bulgarian'],
  ['BF', 'BFA', 'Burkina Faso'], ['BI', 'BDI', 'Burundi'], ['CV', 'CPV', 'Cabo Verde', 'Cape Verde'], ['KH', 'KHM', 'Cambodia', 'Cambodian'],
  ['CM', 'CMR', 'Cameroon', 'Cameroonian'], ['CA', 'CAN', 'Canada', 'Canadian'], ['CF', 'CAF', 'Central African Republic', 'CAR'],
  ['TD', 'TCD', 'Chad', 'Chadian'], ['CL', 'CHL', 'Chile', 'Chilean'], ['CN', 'CHN', 'China', "People's Republic of China", 'PRC', 'Chinese'],
  ['CO', 'COL', 'Colombia', 'Colombian'], ['KM', 'COM', 'Comoros'], ['CG', 'COG', 'Congo', 'Republic of the Congo', 'Congo-Brazzaville'],
  ['CD', 'COD', 'Democratic Republic of the Congo', 'DR Congo', 'DRC', 'Congo-Kinshasa', 'Zaire'], ['CR', 'CRI', 'Costa Rica'],
  ['CI', 'CIV', "Cote d'Ivoire", 'Ivory Coast', 'Ivorian'], ['HR', 'HRV', 'Croatia', 'Croatian'], ['CU', 'CUB', 'Cuba', 'Cuban'],
  ['CY', 'CYP', 'Cyprus', 'Cypriot'], ['CZ', 'CZE', 'Czechia', 'Czech Republic', 'Czech'], ['DK', 'DNK', 'Denmark', 'Danish'], ['DJ', 'DJI', 'Djibouti'],
  ['DM', 'DMA', 'Dominica'], ['DO', 'DOM', 'Dominican Republic'], ['EC', 'ECU', 'Ecuador'], ['EG', 'EGY', 'Egypt', 'Egyptian'],
  ['SV', 'SLV', 'El Salvador'], ['GQ', 'GNQ', 'Equatorial Guinea'], ['ER', 'ERI', 'Eritrea', 'Eritrean'], ['EE', 'EST', 'Estonia', 'Estonian'],
  ['SZ', 'SWZ', 'Eswatini', 'Swaziland'], ['ET', 'ETH', 'Ethiopia', 'Ethiopian'], ['FJ', 'FJI', 'Fiji'], ['FI', 'FIN', 'Finland', 'Finnish'],
  ['FR', 'FRA', 'France', 'French'], ['GA', 'GAB', 'Gabon'], ['GM', 'GMB', 'Gambia', 'The Gambia'], ['GE', 'GEO', 'Georgia', 'Georgian'],
  ['DE', 'DEU', 'Germany', 'German'], ['GH', 'GHA', 'Ghana', 'Ghanaian'], ['GR', 'GRC', 'Greece', 'Greek', 'Hellenic Republic'], ['GD', 'GRD', 'Grenada'],
  ['GT', 'GTM', 'Guatemala'], ['GN', 'GIN', 'Guinea', 'Guinean'], ['GW', 'GNB', 'Guinea-Bissau'], ['GY', 'GUY', 'Guyana'], ['HT', 'HTI', 'Haiti', 'Haitian'],
  ['HN', 'HND', 'Honduras'], ['HU', 'HUN', 'Hungary', 'Hungarian'], ['IS', 'ISL', 'Iceland', 'Icelandic'], ['IN', 'IND', 'India', 'Indian'],
  ['ID', 'IDN', 'Indonesia', 'Indonesian'], ['IR', 'IRN', 'Iran', 'Islamic Republic of Iran', 'Iranian', 'Persia'], ['IQ', 'IRQ', 'Iraq', 'Iraqi'],
  ['IE', 'IRL', 'Ireland', 'Irish', 'Republic of Ireland'], ['IL', 'ISR', 'Israel', 'Israeli'], ['IT', 'ITA', 'Italy', 'Italian'], ['JM', 'JAM', 'Jamaica'],
  ['JP', 'JPN', 'Japan', 'Japanese'], ['JO', 'JOR', 'Jordan', 'Jordanian'], ['KZ', 'KAZ', 'Kazakhstan', 'Kazakh', 'Kazakhstani'], ['KE', 'KEN', 'Kenya', 'Kenyan'],
  ['KI', 'KIR', 'Kiribati'], ['KP', 'PRK', 'North Korea', "Democratic People's Republic of Korea", 'DPRK', 'Korea, North', 'North Korean'],
  ['KR', 'KOR', 'South Korea', 'Republic of Korea', 'Korea, South', 'Korea', 'South Korean'], ['XK', 'XKX', 'Kosovo'], ['KW', 'KWT', 'Kuwait', 'Kuwaiti'],
  ['KG', 'KGZ', 'Kyrgyzstan', 'Kyrgyz Republic', 'Kyrgyz'], ['LA', 'LAO', 'Laos', "Lao People's Democratic Republic", 'Lao'], ['LV', 'LVA', 'Latvia', 'Latvian'],
  ['LB', 'LBN', 'Lebanon', 'Lebanese'], ['LS', 'LSO', 'Lesotho'], ['LR', 'LBR', 'Liberia', 'Liberian'], ['LY', 'LBY', 'Libya', 'Libyan'],
  ['LI', 'LIE', 'Liechtenstein'], ['LT', 'LTU', 'Lithuania', 'Lithuanian'], ['LU', 'LUX', 'Luxembourg'], ['MG', 'MDG', 'Madagascar'], ['MW', 'MWI', 'Malawi'],
  ['MY', 'MYS', 'Malaysia', 'Malaysian'], ['MV', 'MDV', 'Maldives'], ['ML', 'MLI', 'Mali', 'Malian'], ['MT', 'MLT', 'Malta', 'Maltese'],
  ['MH', 'MHL', 'Marshall Islands'], ['MR', 'MRT', 'Mauritania', 'Mauritanian'], ['MU', 'MUS', 'Mauritius'], ['MX', 'MEX', 'Mexico', 'Mexican'],
  ['FM', 'FSM', 'Micronesia'], ['MD', 'MDA', 'Moldova', 'Republic of Moldova', 'Moldovan'], ['MC', 'MCO', 'Monaco'], ['MN', 'MNG', 'Mongolia', 'Mongolian'],
  ['ME', 'MNE', 'Montenegro'], ['MA', 'MAR', 'Morocco', 'Moroccan'], ['MZ', 'MOZ', 'Mozambique'], ['MM', 'MMR', 'Myanmar', 'Burma', 'Burmese'],
  ['NA', 'NAM', 'Namibia'], ['NR', 'NRU', 'Nauru'], ['NP', 'NPL', 'Nepal', 'Nepalese', 'Nepali'], ['NL', 'NLD', 'Netherlands', 'The Netherlands', 'Holland', 'Dutch'],
  ['NZ', 'NZL', 'New Zealand'], ['NI', 'NIC', 'Nicaragua'], ['NE', 'NER', 'Niger'], ['NG', 'NGA', 'Nigeria', 'Nigerian'], ['MK', 'MKD', 'North Macedonia', 'Macedonia'],
  ['NO', 'NOR', 'Norway', 'Norwegian'], ['OM', 'OMN', 'Oman', 'Omani'], ['PK', 'PAK', 'Pakistan', 'Pakistani'], ['PW', 'PLW', 'Palau'],
  ['PS', 'PSE', 'Palestine', 'State of Palestine', 'Palestinian', 'West Bank', 'Gaza'], ['PA', 'PAN', 'Panama', 'Panamanian'], ['PG', 'PNG', 'Papua New Guinea'],
  ['PY', 'PRY', 'Paraguay'], ['PE', 'PER', 'Peru', 'Peruvian'], ['PH', 'PHL', 'Philippines', 'Filipino', 'Philippine'], ['PL', 'POL', 'Poland', 'Polish'],
  ['PT', 'PRT', 'Portugal', 'Portuguese'], ['QA', 'QAT', 'Qatar', 'Qatari'], ['RO', 'ROU', 'Romania', 'Romanian'],
  ['RU', 'RUS', 'Russia', 'Russian Federation', 'Russian'], ['RW', 'RWA', 'Rwanda'], ['KN', 'KNA', 'Saint Kitts and Nevis'], ['LC', 'LCA', 'Saint Lucia'],
  ['VC', 'VCT', 'Saint Vincent and the Grenadines'], ['WS', 'WSM', 'Samoa'], ['SM', 'SMR', 'San Marino'], ['ST', 'STP', 'Sao Tome and Principe'],
  ['SA', 'SAU', 'Saudi Arabia', 'Saudi'], ['SN', 'SEN', 'Senegal', 'Senegalese'], ['RS', 'SRB', 'Serbia', 'Serbian'], ['SC', 'SYC', 'Seychelles'],
  ['SL', 'SLE', 'Sierra Leone'], ['SG', 'SGP', 'Singapore', 'Singaporean'], ['SK', 'SVK', 'Slovakia', 'Slovak'], ['SI', 'SVN', 'Slovenia', 'Slovenian'],
  ['SB', 'SLB', 'Solomon Islands'], ['SO', 'SOM', 'Somalia', 'Somali'], ['ZA', 'ZAF', 'South Africa', 'South African'], ['SS', 'SSD', 'South Sudan', 'South Sudanese'],
  ['ES', 'ESP', 'Spain', 'Spanish'], ['LK', 'LKA', 'Sri Lanka', 'Sri Lankan'], ['SD', 'SDN', 'Sudan', 'Sudanese'], ['SR', 'SUR', 'Suriname'],
  ['SE', 'SWE', 'Sweden', 'Swedish'], ['CH', 'CHE', 'Switzerland', 'Swiss'], ['SY', 'SYR', 'Syria', 'Syrian Arab Republic', 'Syrian'],
  ['TW', 'TWN', 'Taiwan', 'Taiwanese'], ['TJ', 'TJK', 'Tajikistan', 'Tajik'], ['TZ', 'TZA', 'Tanzania', 'United Republic of Tanzania'], ['TH', 'THA', 'Thailand', 'Thai'],
  ['TL', 'TLS', 'Timor-Leste', 'East Timor'], ['TG', 'TGO', 'Togo'], ['TO', 'TON', 'Tonga'], ['TT', 'TTO', 'Trinidad and Tobago'], ['TN', 'TUN', 'Tunisia', 'Tunisian'],
  ['TR', 'TUR', 'Turkey', 'Turkiye', 'Türkiye', 'Turkish'], ['TM', 'TKM', 'Turkmenistan', 'Turkmen'], ['TV', 'TUV', 'Tuvalu'], ['UG', 'UGA', 'Uganda', 'Ugandan'],
  ['UA', 'UKR', 'Ukraine', 'Ukrainian'], ['AE', 'ARE', 'United Arab Emirates', 'UAE', 'Emirati'],
  ['GB', 'GBR', 'United Kingdom', 'UK', 'Great Britain', 'Britain', 'British', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  ['US', 'USA', 'United States', 'United States of America', 'America', 'American'], ['UY', 'URY', 'Uruguay'], ['UZ', 'UZB', 'Uzbekistan', 'Uzbek'],
  ['VU', 'VUT', 'Vanuatu'], ['VA', 'VAT', 'Holy See', 'Vatican'], ['VE', 'VEN', 'Venezuela', 'Bolivarian Republic of Venezuela', 'Venezuelan'],
  ['VN', 'VNM', 'Vietnam', 'Viet Nam', 'Vietnamese'], ['YE', 'YEM', 'Yemen', 'Yemeni'], ['ZM', 'ZMB', 'Zambia', 'Zambian'], ['ZW', 'ZWE', 'Zimbabwe', 'Zimbabwean'],
  ['HK', 'HKG', 'Hong Kong'], ['MO', 'MAC', 'Macao', 'Macau'], ['VG', 'VGB', 'British Virgin Islands'], ['KY', 'CYM', 'Cayman Islands'], ['GI', 'GIB', 'Gibraltar'],
  ['JE', 'JEY', 'Jersey'], ['GG', 'GGY', 'Guernsey'], ['IM', 'IMN', 'Isle of Man'], ['BM', 'BMU', 'Bermuda'], ['PR', 'PRI', 'Puerto Rico'],
  ['CW', 'CUW', 'Curacao'], ['AW', 'ABW', 'Aruba'], ['SX', 'SXM', 'Sint Maarten'], ['TC', 'TCA', 'Turks and Caicos Islands'], ['AI', 'AIA', 'Anguilla'],
  ['GL', 'GRL', 'Greenland'], ['FO', 'FRO', 'Faroe Islands'], ['NC', 'NCL', 'New Caledonia'], ['PF', 'PYF', 'French Polynesia'],
  ['SU', 'SUN', 'Soviet Union', 'USSR'], ['YU', 'YUG', 'Yugoslavia'],
];

const key = (text: string): string => foldLatin(text).replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|of)\b/g, ' ').replace(/\s+/g, ' ').trim();

const INDEX = new Map<string, string>();
for (const row of COUNTRIES) {
  const code = row[0]!;
  INDEX.set(code.toLowerCase(), code);
  for (const name of row.slice(1)) INDEX.set(key(name), code);
}

/** A country's ISO alpha-2 code from a code, a name, an alternative or a nationality; undefined where none is known. */
export function countryCode(text: string): string | undefined {
  const k = key(text);
  if (k === '') return undefined;
  return INDEX.get(k) ?? INDEX.get(k.replace(/\s/g, ''));
}

/** Every country a value names: one, or several split by comma, semicolon, slash or "and". */
export function countryCodes(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  const out = new Set<string>();
  for (const item of items) {
    const text = String(item);
    const whole = countryCode(text);
    if (whole !== undefined) { out.add(whole); continue; }
    for (const piece of text.split(/[,;/|]|\band\b/)) {
      const code = countryCode(piece);
      if (code !== undefined) out.add(code);
    }
  }
  return [...out].sort();
}
