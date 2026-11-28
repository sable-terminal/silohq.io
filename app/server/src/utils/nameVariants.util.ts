// Name variants for screening (D307), in folded Latin (nameText.util.ts): what a matcher must
// know that spelling and sound do not tell it. Pure data and lookups.
//
// - Equivalents: names that are one name across languages, transliterations and familiar forms
//   (Muhammad, Mohammed, Mehmet; Aleksandr, Alexander, Sasha; Ivan, John, Juan, Johann;
//   Yusuf, Joseph; Zhang, Chang, Cheung). Each group is one equivalence class; a name in two
//   groups is equivalent to both. The groups are curated, not learnt: a pair the dictionary
//   does not hold is left to the phonetic and spelling comparisons.
// - Particles (al, bin, van, de), honorifics and titles (Sheikh, Dr, General), generational
//   suffixes (Jr, III): parts of a written name that say little about who it is.
// - Organisations' legal forms (Ltd, LLC, GmbH, OOO) and common words (group, holdings,
//   trading): parts of a company's name that say little about which company it is.

const GROUPS: readonly (readonly string[])[] = [
  // Arabic and Islamic names, and their Turkish, Persian, West African and biblical forms.
  ['muhammad', 'mohammad', 'mohammed', 'muhammed', 'mohamed', 'mohamad', 'muhamad', 'mohd', 'mohamud', 'mahomed', 'mehmet', 'mehmed', 'mamadou', 'muhamed', 'mouhamed'],
  ['ahmad', 'ahmed', 'ahmet', 'achmed', 'ahmadou'], ['mahmoud', 'mahmud', 'mahmood', 'mehmood', 'mahmut'], ['mustafa', 'mostafa', 'moustafa', 'mustapha', 'mostapha'],
  ['hussein', 'husayn', 'hussain', 'husain', 'hossein', 'huseyin', 'husein'], ['hassan', 'hasan', 'hasson'], ['ali', 'aly'], ['omar', 'umar', 'omer', 'oumar'],
  ['osama', 'usama', 'usamah', 'ousama'], ['abdullah', 'abdallah', 'abdulla', 'abdellah', 'abdoulah'], ['abdul', 'abdel', 'abd', 'abdal', 'abdoul', 'abdu'],
  ['abdulrahman', 'abdelrahman', 'abdurrahman', 'abdirahman', 'abderrahmane'], ['ibrahim', 'ebrahim', 'abraham', 'avraham', 'ibrahima', 'brahim'],
  ['yusuf', 'yousef', 'youssef', 'yusef', 'yousuf', 'josef', 'joseph', 'jusuf', 'iosif', 'osip', 'giuseppe', 'jose'], ['yunus', 'younis', 'younes', 'yunis', 'jonah', 'jonas'],
  ['isa', 'eesa', 'issa'], ['musa', 'moussa', 'mousa', 'moses', 'moshe', 'moise', 'moises'],
  ['suleiman', 'sulayman', 'soliman', 'solomon', 'shlomo', 'suleyman', 'sulaiman', 'souleymane'],
  ['yaqub', 'yakub', 'yacoub', 'jacob', 'yaakov', 'yakov', 'jakob', 'iakov', 'jacques', 'giacomo', 'jakub'],
  ['khalid', 'khaled', 'halid', 'khaleed'], ['khalil', 'khaleel', 'halil'], ['saeed', 'said', 'saeid', 'saied'], ['sayed', 'sayyid', 'syed', 'seyed', 'sayyed'],
  ['nasser', 'nasir', 'naser', 'nassir', 'nasr'], ['jamal', 'gamal', 'djamal'], ['faisal', 'faysal', 'feisal', 'faycal'], ['tariq', 'tarek', 'tarik', 'tareq'],
  ['karim', 'kareem', 'kerim'], ['rahman', 'rehman', 'rahmon'], ['rashid', 'rasheed', 'rachid', 'reshid'], ['hamid', 'hameed', 'hamed'],
  ['jafar', 'jaafar', 'gafar', 'djafar'], ['qasim', 'kassem', 'qassem', 'kasim', 'qasem'], ['zubair', 'zubayr', 'zubeir', 'zoubeir'],
  ['usman', 'osman', 'uthman', 'othman', 'ousmane', 'osmane'], ['hamza', 'hamzah'], ['yasin', 'yassin', 'yaseen', 'yassine'], ['bakr', 'bakar', 'bakir'],
  ['hafiz', 'hafez', 'hafeez'], ['habib', 'habeeb'], ['aziz', 'azeez'], ['dawood', 'dawud', 'daoud', 'david', 'dawid', 'davit', 'davide'],
  ['fatima', 'fatimah', 'fatma', 'fatemeh', 'fatoumata'], ['aisha', 'ayesha', 'aicha', 'aysha', 'ayse'], ['khadija', 'khadijah', 'hatice'],
  // Slavic names and their Western equivalents and familiar forms.
  ['aleksandr', 'alexander', 'aleksander', 'alexandr', 'alexandre', 'alessandro', 'alejandro', 'oleksandr', 'sasha', 'sacha', 'shura', 'alex'],
  ['aleksei', 'alexei', 'alexey', 'aleksey', 'alexis', 'oleksiy', 'oleksii'], ['andrei', 'andrey', 'andrew', 'andreas', 'andre', 'andrzej', 'andrii', 'andriy', 'andres'],
  ['dmitri', 'dmitry', 'dmitrii', 'dimitri', 'dimitry', 'demetrius', 'dima', 'dmytro'], ['evgeni', 'evgeny', 'yevgeny', 'yevgeniy', 'eugene', 'evgenii', 'yevhen', 'zhenya', 'eugenio'],
  ['ivan', 'iwan', 'john', 'juan', 'jean', 'johann', 'johannes', 'giovanni', 'joao', 'jan', 'hans', 'sean', 'ian', 'evan', 'ioan', 'ion', 'yahya', 'yohannes'],
  ['mikhail', 'michael', 'michel', 'miguel', 'michele', 'mihail', 'mykhailo', 'mikhailo', 'misha', 'mikael', 'mikkel', 'michal'],
  ['nikolai', 'nikolay', 'nicholas', 'nicolas', 'nikola', 'mykola', 'kolya', 'nicola', 'niklas', 'nikolaos'], ['pavel', 'paul', 'paolo', 'pablo', 'pavlo', 'pawel'],
  ['pyotr', 'petr', 'peter', 'pierre', 'pedro', 'pietro', 'petro', 'piotr', 'petar'], ['sergei', 'sergey', 'sergii', 'serhiy', 'serhii', 'sergio', 'serge', 'seryozha'],
  ['vladimir', 'volodymyr', 'wladimir', 'volodya', 'wlodzimierz'], ['yuri', 'yury', 'yuriy', 'iurii', 'jurij', 'juri', 'yurii', 'georgi', 'georgy', 'georgiy', 'george', 'jorge', 'giorgio', 'jerzy', 'heorhiy', 'giorgi'],
  ['konstantin', 'constantine', 'kostya', 'kostiantyn', 'konstantinos'], ['grigori', 'grigory', 'gregory', 'grzegorz', 'hryhoriy', 'gregorio'], ['anatoli', 'anatoly', 'anatolii', 'anatoliy'],
  ['viktor', 'victor', 'wiktor', 'vittorio'], ['igor', 'ihor'], ['vasili', 'vasily', 'vasiliy', 'basil', 'wassily', 'vasyl'], ['fyodor', 'fedor', 'theodore', 'feodor', 'teodor'],
  ['maksim', 'maxim', 'maksym', 'maxime'], ['tatiana', 'tatyana', 'tetiana', 'tatjana'], ['yelena', 'elena', 'helen', 'helena', 'olena', 'alena', 'alyona', 'jelena', 'ellen'],
  ['yekaterina', 'ekaterina', 'katerina', 'catherine', 'katherine', 'kateryna', 'katya', 'catalina', 'caterina', 'katarzyna'], ['natalia', 'natalya', 'nataliya', 'natasha', 'natalie'],
  ['olga', 'olha'], ['svetlana', 'sveta'], ['anna', 'hanna', 'anya', 'ann', 'anne', 'ana', 'hannah'], ['maria', 'mariya', 'mary', 'marie', 'masha', 'mariia', 'mariam', 'maryam', 'miriam'],
  ['irina', 'iryna', 'irene', 'irena'], ['yulia', 'yuliya', 'julia', 'iuliia', 'yuliia', 'julie', 'giulia'],
  // Western names and their familiar forms.
  ['william', 'bill', 'will', 'billy', 'wilhelm', 'guillermo', 'guillaume', 'willem', 'liam'], ['robert', 'bob', 'rob', 'bobby', 'roberto', 'robbie'],
  ['richard', 'rick', 'dick', 'ricardo', 'riccardo', 'rich'], ['james', 'jim', 'jimmy', 'jaime', 'jamie'], ['elizabeth', 'liz', 'beth', 'betty', 'elisabeth', 'eliza', 'elisabetta'],
  ['margaret', 'maggie', 'peggy', 'margarita', 'marguerite', 'margherita'], ['thomas', 'tom', 'tommy', 'tomas', 'tomasz', 'foma', 'tomaso'],
  ['charles', 'charlie', 'chuck', 'carlos', 'karl', 'carl', 'carlo', 'karol'], ['edward', 'ed', 'ted', 'eduardo', 'edouard', 'eddie'],
  ['henry', 'harry', 'enrique', 'henri', 'heinrich', 'enrico', 'henryk'], ['francis', 'frank', 'francisco', 'francois', 'franz', 'francesco', 'franciszek'],
  ['anthony', 'tony', 'antonio', 'anton', 'antoine', 'antoni'], ['christopher', 'chris', 'kristof', 'krzysztof', 'christophe', 'cristobal', 'christoph'],
  ['stephen', 'steven', 'steve', 'stefan', 'stephane', 'esteban', 'stepan', 'stefano'], ['samuel', 'sam', 'shmuel'], ['daniel', 'dan', 'danny', 'daniele'],
  ['benjamin', 'benji', 'benyamin', 'binyamin'], ['matthew', 'matt', 'matteo', 'mateo', 'matthias', 'mateusz', 'matvei', 'matvey'],
  // Names often a letter from another name, held apart so that neither is taken for a misspelling of the other.
  ['marina', 'maryna'], ['mario', 'marius'], ['jane', 'jayne'], ['joan', 'joanna', 'johanna', 'joanne'], ['janet', 'janette'], ['ana', 'anna'],
  ['karina', 'carina'], ['carla', 'karla'], ['adam'], ['adem'], ['amin', 'ameen'], ['amina', 'aminah'], ['hana', 'hanaa'], ['sara', 'sarah'],
  ['yasmin', 'yasmine', 'jasmine'], ['nadia', 'nadya', 'nadezhda'], ['diana', 'dianne'], ['dina', 'deena'], ['lena'], ['lina', 'leena'],
  // Chinese surnames in pinyin, Wade-Giles and Cantonese; Korean surnames' romanisations.
  ['zhang', 'chang', 'cheung', 'cheong'], ['wang', 'wong'], ['li', 'lee', 'lei'], ['chen', 'chan', 'tan'], ['liu', 'lau', 'lao'], ['huang', 'hwang'],
  ['zhou', 'chou', 'chow', 'chau'], ['xu', 'hsu', 'tsui', 'hui'], ['sun', 'suen', 'soon'], ['zhao', 'chao', 'chiu'], ['yang', 'yeung', 'yeong'], ['lin', 'lam'],
  ['guo', 'kuo', 'kwok'], ['ma', 'mah'], ['zhu', 'chu', 'chue'], ['he', 'ho'], ['kim', 'gim'], ['yi', 'rhee', 'ri'], ['park', 'pak', 'bak'], ['choi', 'choe', 'chey'],
];

const CLASS = new Map<string, Set<number>>();
GROUPS.forEach((group, i) => {
  for (const name of group) CLASS.set(name, (CLASS.get(name) ?? new Set()).add(i));
});

/** The equivalence classes a folded name belongs to; empty where the dictionary does not hold it. */
export const equivalenceClasses = (name: string): ReadonlySet<number> => CLASS.get(name) ?? new Set<number>();

/** Whether two folded names are one name by the dictionary. */
export function equivalent(a: string, b: string): boolean {
  const ca = CLASS.get(a);
  const cb = CLASS.get(b);
  if (ca === undefined || cb === undefined) return false;
  for (const c of ca) if (cb.has(c)) return true;
  return false;
}

export const PARTICLES = new Set([
  'al', 'el', 'ul', 'bin', 'ben', 'ibn', 'bint', 'binti', 'binte', 'abu', 'abou', 'umm', 'ould', 'van', 'von', 'der', 'den', 'de', 'da', 'di', 'del', 'della',
  'du', 'la', 'le', 'dos', 'das', 'do', 'st', 'saint', 'y', 'e', 'ter', 'ten', 'zu',
]);

export const HONORIFICS = new Set([
  'mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'professor', 'sir', 'dame', 'lord', 'lady', 'sheikh', 'shaikh', 'sheik', 'shaykh', 'haji', 'hajji', 'hajj',
  'mullah', 'mulla', 'imam', 'emir', 'general', 'gen', 'colonel', 'col', 'major', 'maj', 'captain', 'capt', 'lieutenant', 'lt', 'sergeant', 'sgt', 'admiral',
  'adm', 'brigadier', 'president', 'minister', 'judge', 'rev', 'reverend', 'father', 'fr', 'ayatollah', 'hojatoleslam', 'mufti', 'maulana', 'sayyida',
  // The hereditary title of the Prophet's descendants, written before a name.
  'seyed', 'sayyid', 'syed', 'sayed', 'sayyed', 'seyyed',
]);

export const SUFFIXES = new Set(['jr', 'junior', 'sr', 'senior', 'ii', 'iii', 'iv', 'v']);

export const LEGAL_FORMS = new Set([
  'ltd', 'limited', 'llc', 'llp', 'lp', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag', 'sa', 'sarl', 'sas', 'spa', 'srl',
  'bv', 'nv', 'oy', 'ab', 'as', 'asa', 'aps', 'kg', 'kk', 'pte', 'pty', 'bhd', 'sdn', 'ooo', 'oao', 'zao', 'pao', 'ao', 'pjsc', 'ojsc', 'cjsc', 'jsc', 'tov',
  'fze', 'fzco', 'fzc', 'dmcc', 'sal', 'wll', 'est', 'establishment', 'cv', 'sl', 'sau', 'kft', 'zrt', 'sro', 'doo', 'ad', 'ead', 'ltda', 'eireli', 'gie',
]);

export const ORGANISATION_WORDS = new Set([
  'the', 'and', 'of', 'for', 'group', 'holding', 'holdings', 'international', 'intl', 'trading', 'trade', 'enterprises', 'enterprise', 'services', 'industries',
  'industry', 'global', 'investment', 'investments', 'general', 'commercial', 'import', 'export', 'logistics', 'shipping',
]);
