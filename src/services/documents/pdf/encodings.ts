/**
 * What the letters of the fonts inside a PDF are called. The names come from the Adobe Glyph List
 * (github.com/adobe-type-tools/agl-aglfn, BSD-3-Clause), cut down to Latin, Greek, Cyrillic and signs.
 */

/** Codes 0x20 to 0xff of Adobe's StandardEncoding and of the Symbol font; \0 is "nothing here". */
const STANDARD =
  ' !"#$%&\u2019()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_\u2018abcdefghijklmnopqrstuvwxyz{|}~\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u00a1\u00a2\u00a3\u2044\u00a5\u0192\u00a7\u00a4\'\u201c\u00ab\u2039\u203a\0\0\0\u2013\u2020\u2021\u00b7\0\u00b6\u2022\u201a\u201e\u201d\u00bb\u2026\u2030\0\u00bf\0`\u00b4\u02c6\u02dc\u00af\u02d8\u02d9\u00a8\0\u02da\u00b8\0\u02dd\u02db\u02c7\u2014\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u00c6\0\u00aa\0\0\0\0\u0141\u00d8\u0152\u00ba\0\0\0\0\0\u00e6\0\0\0\u0131\0\0\u0142\u00f8\u0153\u00df\0\0\0\0';
const SYMBOL =
  ' !\u2200#\u2203%&\u220b()\u2217+,\u2212./0123456789:;<=>?\u2245\u0391\u0392\u03a7\u2206\u0395\u03a6\u0393\u0397\u0399\u03d1\u039a\u039b\u039c\u039d\u039f\u03a0\u0398\u03a1\u03a3\u03a4\u03a5\u03c2\u2126\u039e\u03a8\u0396[\u2234]\u22a5_\0\u03b1\u03b2\u03c7\u03b4\u03b5\u03c6\u03b3\u03b7\u03b9\u03d5\u03ba\u03bb\u00b5\u03bd\u03bf\u03c0\u03b8\u03c1\u03c3\u03c4\u03c5\u03d6\u03c9\u03be\u03c8\u03b6{|}\u223c\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\u20ac\u03d2\u2032\u2264\u2044\u221e\u0192\u2663\u2666\u2665\u2660\u2194\u2190\u2191\u2192\u2193\u00b0\u00b1\u2033\u2265\u00d7\u221d\u2202\u2022\u00f7\u2260\u2261\u2248\u2026\0\0\u21b5\u2135\u2111\u211c\u2118\u2297\u2295\u2205\u2229\u222a\u2283\u2287\u2284\u2282\u2286\u2208\u2209\u2220\u2207\0\0\0\u220f\u221a\u22c5\u00ac\u2227\u2228\u21d4\u21d0\u21d1\u21d2\u21d3\u25ca\u2329\0\0\0\u2211\0\0\0\0\0\0\0\0\0\0\0\u232a\u222b\u2320\0\u2321\0\0\0\0\0\0\0\0\0\0';

/** "step:name": the step from the code point before, in base 36; none when it is the same one. */
const NAMES =
  'w:space 1:exclam 1:quotedbl 1:numbersign 1:dollar 1:percent 1:ampersand 1:quotesingle 1:parenleft ' +
  '1:parenright 1:asterisk 1:plus 1:comma 1:hyphen 1:period 1:slash 1:zero 1:one 1:two 1:three 1:four 1:five ' +
  '1:six 1:seven 1:eight 1:nine 1:colon 1:semicolon 1:less 1:equal 1:greater 1:question 1:at r:bracketleft ' +
  '1:backslash 1:bracketright 1:asciicircum 1:underscore 1:grave r:braceleft 1:bar 1:braceright 1:asciitilde ' +
  'y:nbspace 1:exclamdown 1:cent 1:sterling 1:currency 1:yen 1:brokenbar 1:section 1:dieresis 1:copyright ' +
  '1:ordfeminine 1:guillemotleft 1:logicalnot 1:sfthyphen 1:registered 1:macron 1:degree 1:plusminus 3:acute ' +
  '1:mu 1:paragraph 1:middot :periodcentered 1:cedilla 2:ordmasculine 1:guillemotright 1:onequarter 1:onehalf ' +
  '1:threequarters 1:questiondown 1:Agrave 1:Aacute 1:Acircumflex 1:Atilde 1:Adieresis 1:Aring 1:AE 1:Ccedilla ' +
  '1:Egrave 1:Eacute 1:Ecircumflex 1:Edieresis 1:Igrave 1:Iacute 1:Icircumflex 1:Idieresis 1:Eth 1:Ntilde ' +
  '1:Ograve 1:Oacute 1:Ocircumflex 1:Otilde 1:Odieresis 1:multiply 1:Oslash 1:Ugrave 1:Uacute 1:Ucircumflex ' +
  '1:Udieresis 1:Yacute 1:Thorn 1:germandbls 1:agrave 1:aacute 1:acircumflex 1:atilde 1:adieresis 1:aring 1:ae ' +
  '1:ccedilla 1:egrave 1:eacute 1:ecircumflex 1:edieresis 1:igrave 1:iacute 1:icircumflex 1:idieresis 1:eth ' +
  '1:ntilde 1:ograve 1:oacute 1:ocircumflex 1:otilde 1:odieresis 1:divide 1:oslash 1:ugrave 1:uacute ' +
  '1:ucircumflex 1:udieresis 1:yacute 1:thorn 1:ydieresis 1:Amacron 1:amacron 1:Abreve 1:abreve 1:Aogonek ' +
  '1:aogonek 1:Cacute 1:cacute 1:Ccircumflex 1:ccircumflex 1:Cdot :Cdotaccent 1:cdot :cdotaccent 1:Ccaron ' +
  '1:ccaron 1:Dcaron 1:dcaron 1:Dcroat :Dslash 1:dcroat :dmacron 1:Emacron 1:emacron 1:Ebreve 1:ebreve 1:Edot ' +
  ':Edotaccent 1:edot :edotaccent 1:Eogonek 1:eogonek 1:Ecaron 1:ecaron 1:Gcircumflex 1:gcircumflex 1:Gbreve ' +
  '1:gbreve 1:Gdot :Gdotaccent 1:gdot :gdotaccent 1:Gcedilla :Gcommaaccent 1:gcedilla :gcommaaccent ' +
  '1:Hcircumflex 1:hcircumflex 1:Hbar 1:hbar 1:Itilde 1:itilde 1:Imacron 1:imacron 1:Ibreve 1:ibreve 1:Iogonek ' +
  '1:iogonek 1:Idot :Idotaccent 1:dotlessi 1:IJ 1:ij 1:Jcircumflex 1:jcircumflex 1:Kcedilla :Kcommaaccent ' +
  '1:kcedilla :kcommaaccent 1:kgreenlandic 1:Lacute 1:lacute 1:Lcedilla :Lcommaaccent 1:lcedilla :lcommaaccent ' +
  '1:Lcaron 1:lcaron 1:Ldot :Ldotaccent 1:ldot :ldotaccent 1:Lslash 1:lslash 1:Nacute 1:nacute 1:Ncedilla ' +
  ':Ncommaaccent 1:ncedilla :ncommaaccent 1:Ncaron 1:ncaron 1:napostrophe :quoterightn 1:Eng 1:eng 1:Omacron ' +
  '1:omacron 1:Obreve 1:obreve 1:Odblacute :Ohungarumlaut 1:odblacute :ohungarumlaut 1:OE 1:oe 1:Racute ' +
  '1:racute 1:Rcedilla :Rcommaaccent 1:rcedilla :rcommaaccent 1:Rcaron 1:rcaron 1:Sacute 1:sacute 1:Scircumflex ' +
  '1:scircumflex 1:Scedilla 1:scedilla 1:Scaron 1:scaron 1:Tcedilla :Tcommaaccent 1:tcedilla :tcommaaccent ' +
  '1:Tcaron 1:tcaron 1:Tbar 1:tbar 1:Utilde 1:utilde 1:Umacron 1:umacron 1:Ubreve 1:ubreve 1:Uring 1:uring ' +
  '1:Udblacute :Uhungarumlaut 1:udblacute :uhungarumlaut 1:Uogonek 1:uogonek 1:Wcircumflex 1:wcircumflex ' +
  '1:Ycircumflex 1:ycircumflex 1:Ydieresis 1:Zacute 1:zacute 1:Zdot :Zdotaccent 1:zdot :zdotaccent 1:Zcaron ' +
  '1:zcaron 1:longs :slong 1:bstroke 1:Bhook 1:Btopbar 1:btopbar 1:Tonesix 1:tonesix 1:Oopen 1:Chook 1:chook ' +
  '1:Dafrican 1:Dhook 1:Dtopbar 1:dtopbar 1:deltaturned 1:Ereversed 1:Schwa 1:Eopen 1:Fhook 1:florin 1:Ghook ' +
  '1:Gammaafrican 1:hv 1:Iotaafrican 1:Istroke 1:Khook 1:khook 1:lbar 1:lambdastroke 1:Mturned 1:Nhookleft ' +
  '1:nlegrightlong 1:Ocenteredtilde 1:Ohorn 1:ohorn 1:Oi 1:oi 1:Phook 1:phook 1:yr 1:Tonetwo 1:tonetwo 1:Esh ' +
  '1:eshreversedloop 1:tpalatalhook 1:Thook 1:thook 1:Tretroflexhook 1:Uhorn 1:uhorn 1:Upsilonafrican 1:Vhook ' +
  '1:Yhook 1:yhook 1:Zstroke 1:zstroke 1:Ezh 1:Ezhreversed 1:ezhreversed 1:ezhtail 1:twostroke 1:Tonefive ' +
  '1:tonefive 1:glottalinvertedstroke 1:wynn 1:clickdental 1:clicklateral 1:clickalveolar 1:clickretroflex ' +
  '1:DZcaron 1:Dzcaron 1:dzcaron 1:LJ 1:Lj 1:lj 1:NJ 1:Nj 1:nj 1:Acaron 1:acaron 1:Icaron 1:icaron 1:Ocaron ' +
  '1:ocaron 1:Ucaron 1:ucaron 1:Udieresismacron 1:udieresismacron 1:Udieresisacute 1:udieresisacute ' +
  '1:Udieresiscaron 1:udieresiscaron 1:Udieresisgrave 1:udieresisgrave 1:eturned 1:Adieresismacron ' +
  '1:adieresismacron 1:Adotmacron 1:adotmacron 1:AEmacron 1:aemacron 1:Gstroke 1:gstroke 1:Gcaron 1:gcaron ' +
  '1:Kcaron 1:kcaron 1:Oogonek 1:oogonek 1:Oogonekmacron 1:oogonekmacron 1:Ezhcaron 1:ezhcaron 1:jcaron 1:DZ ' +
  '1:Dz 1:dz 1:Gacute 1:gacute 5:Aringacute 1:aringacute 1:AEacute 1:aeacute 1:Oslashacute :Ostrokeacute ' +
  '1:oslashacute :ostrokeacute 1:Adblgrave 1:adblgrave 1:Ainvertedbreve 1:ainvertedbreve 1:Edblgrave ' +
  '1:edblgrave 1:Einvertedbreve 1:einvertedbreve 1:Idblgrave 1:idblgrave 1:Iinvertedbreve 1:iinvertedbreve ' +
  '1:Odblgrave 1:odblgrave 1:Oinvertedbreve 1:oinvertedbreve 1:Rdblgrave 1:rdblgrave 1:Rinvertedbreve ' +
  '1:rinvertedbreve 1:Udblgrave 1:udblgrave 1:Uinvertedbreve 1:uinvertedbreve 1:Scommaaccent 1:scommaaccent ' +
  'u:dotlessj 3z:circumflex 1:caron h:breve 1:dotaccent 1:ring 1:ogonek 1:tilde 1:hungarumlaut z:gravecomb ' +
  '1:acutecomb 2:tildecomb 6:hookabovecomb q:dotbelowcomb 29:numeralsigngreek 1:numeralsignlowergreek ' +
  '5:ypogegrammeni 4:questiongreek 6:tonos 1:dialytikatonos :dieresistonos 1:Alphatonos 1:anoteleia ' +
  '1:Epsilontonos 1:Etatonos 1:Iotatonos 2:Omicrontonos 2:Upsilontonos 1:Omegatonos 1:iotadieresistonos 1:Alpha ' +
  '1:Beta 1:Gamma 1:Deltagreek 1:Epsilon 1:Zeta 1:Eta 1:Theta 1:Iota 1:Kappa 1:Lambda 1:Mu 1:Nu 1:Xi 1:Omicron ' +
  '1:Pi 1:Rho 2:Sigma 1:Tau 1:Upsilon 1:Phi 1:Chi 1:Psi 1:Omegagreek 1:Iotadieresis 1:Upsilondieresis ' +
  '1:alphatonos 1:epsilontonos 1:etatonos 1:iotatonos 1:upsilondieresistonos 1:alpha 1:beta 1:gamma 1:delta ' +
  '1:epsilon 1:zeta 1:eta 1:theta 1:iota 1:kappa 1:lambda 1:mugreek 1:nu 1:xi 1:omicron 1:pi 1:rho 1:sigma1 ' +
  ':sigmafinal 1:sigma 1:tau 1:upsilon 1:phi 1:chi 1:psi 1:omega 1:iotadieresis 1:upsilondieresis ' +
  '1:omicrontonos 1:upsilontonos 1:omegatonos 2:betasymbolgreek 1:theta1 :thetasymbolgreek 1:Upsilon1 ' +
  ':Upsilonhooksymbol 1:Upsilonacutehooksymbolgreek 1:Upsilondieresishooksymbolgreek 1:phi1 :phisymbolgreek ' +
  '1:omega1 :pisymbolgreek 4:Stigmagreek 2:Digammagreek 2:Koppagreek 2:Sampigreek 2:Sheicoptic 1:sheicoptic ' +
  '1:Feicoptic 1:feicoptic 1:Kheicoptic 1:kheicoptic 1:Horicoptic 1:horicoptic 1:Gangiacoptic 1:gangiacoptic ' +
  '1:Shimacoptic 1:shimacoptic 1:Deicoptic 1:deicoptic 1:kappasymbolgreek 1:rhosymbolgreek ' +
  '1:sigmalunatesymbolgreek 1:yotgreek e:Iocyrillic :afii10023 1:Djecyrillic :afii10051 1:Gjecyrillic ' +
  ':afii10052 1:Ecyrillic :afii10053 1:Dzecyrillic :afii10054 1:Icyrillic :afii10055 1:Yicyrillic :afii10056 ' +
  '1:Jecyrillic :afii10057 1:Ljecyrillic :afii10058 1:Njecyrillic :afii10059 1:Tshecyrillic :afii10060 ' +
  '1:Kjecyrillic :afii10061 2:Ushortcyrillic :afii10062 1:Dzhecyrillic :afii10145 1:Acyrillic :afii10017 ' +
  '1:Becyrillic :afii10018 1:Vecyrillic :afii10019 1:Gecyrillic :afii10020 1:Decyrillic :afii10021 1:Iecyrillic ' +
  ':afii10022 1:Zhecyrillic :afii10024 1:Zecyrillic :afii10025 1:Iicyrillic :afii10026 1:Iishortcyrillic ' +
  ':afii10027 1:Kacyrillic :afii10028 1:Elcyrillic :afii10029 1:Emcyrillic :afii10030 1:Encyrillic :afii10031 ' +
  '1:Ocyrillic :afii10032 1:Pecyrillic :afii10033 1:Ercyrillic :afii10034 1:Escyrillic :afii10035 1:Tecyrillic ' +
  ':afii10036 1:Ucyrillic :afii10037 1:Efcyrillic :afii10038 1:Khacyrillic :afii10039 1:Tsecyrillic :afii10040 ' +
  '1:Checyrillic :afii10041 1:Shacyrillic :afii10042 1:Shchacyrillic :afii10043 1:Hardsigncyrillic :afii10044 ' +
  '1:Yericyrillic :afii10045 1:Softsigncyrillic :afii10046 1:Ereversedcyrillic :afii10047 1:IUcyrillic ' +
  ':afii10048 1:IAcyrillic :afii10049 1:acyrillic :afii10065 1:afii10066 :becyrillic 1:afii10067 :vecyrillic ' +
  '1:afii10068 :gecyrillic 1:afii10069 :decyrillic 1:afii10070 :iecyrillic 1:afii10072 :zhecyrillic 1:afii10073 ' +
  ':zecyrillic 1:afii10074 :iicyrillic 1:afii10075 :iishortcyrillic 1:afii10076 :kacyrillic 1:afii10077 ' +
  ':elcyrillic 1:afii10078 :emcyrillic 1:afii10079 :encyrillic 1:afii10080 :ocyrillic 1:afii10081 :pecyrillic ' +
  '1:afii10082 :ercyrillic 1:afii10083 :escyrillic 1:afii10084 :tecyrillic 1:afii10085 :ucyrillic 1:afii10086 ' +
  ':efcyrillic 1:afii10087 :khacyrillic 1:afii10088 :tsecyrillic 1:afii10089 :checyrillic 1:afii10090 ' +
  ':shacyrillic 1:afii10091 :shchacyrillic 1:afii10092 :hardsigncyrillic 1:afii10093 :yericyrillic 1:afii10094 ' +
  ':softsigncyrillic 1:afii10095 :ereversedcyrillic 1:afii10096 :iucyrillic 1:afii10097 :iacyrillic 2:afii10071 ' +
  ':iocyrillic 1:afii10099 :djecyrillic 1:afii10100 :gjecyrillic 1:afii10101 :ecyrillic 1:afii10102 ' +
  ':dzecyrillic 1:afii10103 :icyrillic 1:afii10104 :yicyrillic 1:afii10105 :jecyrillic 1:afii10106 :ljecyrillic ' +
  '1:afii10107 :njecyrillic 1:afii10108 :tshecyrillic 1:afii10109 :kjecyrillic 2:afii10110 :ushortcyrillic ' +
  '1:afii10193 :dzhecyrillic 1:Omegacyrillic 1:omegacyrillic 1:Yatcyrillic :afii10146 1:afii10194 :yatcyrillic ' +
  '1:Eiotifiedcyrillic 1:eiotifiedcyrillic 1:Yuslittlecyrillic 1:yuslittlecyrillic 1:Yuslittleiotifiedcyrillic ' +
  '1:yuslittleiotifiedcyrillic 1:Yusbigcyrillic 1:yusbigcyrillic 1:Yusbigiotifiedcyrillic ' +
  '1:yusbigiotifiedcyrillic 1:Ksicyrillic 1:ksicyrillic 1:Psicyrillic 1:psicyrillic 1:Fitacyrillic :afii10147 ' +
  '1:afii10195 :fitacyrillic 1:Izhitsacyrillic :afii10148 1:afii10196 :izhitsacyrillic ' +
  '1:Izhitsadblgravecyrillic 1:izhitsadblgravecyrillic 1:Ukcyrillic 1:ukcyrillic 1:Omegaroundcyrillic ' +
  '1:omegaroundcyrillic 1:Omegatitlocyrillic 1:omegatitlocyrillic 1:Otcyrillic 1:otcyrillic 1:Koppacyrillic ' +
  '1:koppacyrillic 1:thousandcyrillic e:Gheupturncyrillic :afii10050 1:afii10098 :gheupturncyrillic ' +
  '1:Ghestrokecyrillic 1:ghestrokecyrillic 1:Ghemiddlehookcyrillic 1:ghemiddlehookcyrillic ' +
  '1:Zhedescendercyrillic 1:zhedescendercyrillic 1:Zedescendercyrillic 1:zedescendercyrillic ' +
  '1:Kadescendercyrillic 1:kadescendercyrillic 1:Kaverticalstrokecyrillic 1:kaverticalstrokecyrillic ' +
  '1:Kastrokecyrillic 1:kastrokecyrillic 1:Kabashkircyrillic 1:kabashkircyrillic 1:Endescendercyrillic ' +
  '1:endescendercyrillic 1:Enghecyrillic 1:enghecyrillic 1:Pemiddlehookcyrillic 1:pemiddlehookcyrillic ' +
  '1:Haabkhasiancyrillic 1:haabkhasiancyrillic 1:Esdescendercyrillic 1:esdescendercyrillic ' +
  '1:Tedescendercyrillic 1:tedescendercyrillic 1:Ustraightcyrillic 1:ustraightcyrillic ' +
  '1:Ustraightstrokecyrillic 1:ustraightstrokecyrillic 1:Hadescendercyrillic 1:hadescendercyrillic ' +
  '1:Tetsecyrillic 1:tetsecyrillic 1:Chedescendercyrillic 1:chedescendercyrillic 1:Cheverticalstrokecyrillic ' +
  '1:cheverticalstrokecyrillic 1:Shhacyrillic 1:shhacyrillic 1:Cheabkhasiancyrillic 1:cheabkhasiancyrillic ' +
  '1:Chedescenderabkhasiancyrillic 1:chedescenderabkhasiancyrillic 1:palochkacyrillic 1:Zhebrevecyrillic ' +
  '1:zhebrevecyrillic 1:Kahookcyrillic 1:kahookcyrillic 3:Enhookcyrillic 1:enhookcyrillic ' +
  '3:Chekhakassiancyrillic 1:chekhakassiancyrillic 4:Abrevecyrillic 1:abrevecyrillic 1:Adieresiscyrillic ' +
  '1:adieresiscyrillic 1:Aiecyrillic 1:aiecyrillic 1:Iebrevecyrillic 1:iebrevecyrillic 1:Schwacyrillic ' +
  '1:afii10846 :schwacyrillic 1:Schwadieresiscyrillic 1:schwadieresiscyrillic 1:Zhedieresiscyrillic ' +
  '1:zhedieresiscyrillic 1:Zedieresiscyrillic 1:zedieresiscyrillic 1:Dzeabkhasiancyrillic ' +
  '1:dzeabkhasiancyrillic 1:Imacroncyrillic 1:imacroncyrillic 1:Idieresiscyrillic 1:idieresiscyrillic ' +
  '1:Odieresiscyrillic 1:odieresiscyrillic 1:Obarredcyrillic 1:obarredcyrillic 1:Obarreddieresiscyrillic ' +
  '1:obarreddieresiscyrillic 3:Umacroncyrillic 1:umacroncyrillic 1:Udieresiscyrillic 1:udieresiscyrillic ' +
  '1:Uhungarumlautcyrillic 1:uhungarumlautcyrillic 1:Chedieresiscyrillic 1:chedieresiscyrillic ' +
  '3:Yerudieresiscyrillic 1:yerudieresiscyrillic 51j:Wgrave 1:wgrave 1:Wacute 1:wacute 1:Wdieresis 1:wdieresis ' +
  'r:Adotbelow 1:adotbelow 1:Ahookabove 1:ahookabove 1:Acircumflexacute 1:acircumflexacute 1:Acircumflexgrave ' +
  '1:acircumflexgrave 1:Acircumflexhookabove 1:acircumflexhookabove 1:Acircumflextilde 1:acircumflextilde ' +
  '1:Acircumflexdotbelow 1:acircumflexdotbelow 1:Abreveacute 1:abreveacute 1:Abrevegrave 1:abrevegrave ' +
  '1:Abrevehookabove 1:abrevehookabove 1:Abrevetilde 1:abrevetilde 1:Abrevedotbelow 1:abrevedotbelow ' +
  '1:Edotbelow 1:edotbelow 1:Ehookabove 1:ehookabove 1:Etilde 1:etilde 1:Ecircumflexacute 1:ecircumflexacute ' +
  '1:Ecircumflexgrave 1:ecircumflexgrave 1:Ecircumflexhookabove 1:ecircumflexhookabove 1:Ecircumflextilde ' +
  '1:ecircumflextilde 1:Ecircumflexdotbelow 1:ecircumflexdotbelow 1:Ihookabove 1:ihookabove 1:Idotbelow ' +
  '1:idotbelow 1:Odotbelow 1:odotbelow 1:Ohookabove 1:ohookabove 1:Ocircumflexacute 1:ocircumflexacute ' +
  '1:Ocircumflexgrave 1:ocircumflexgrave 1:Ocircumflexhookabove 1:ocircumflexhookabove 1:Ocircumflextilde ' +
  '1:ocircumflextilde 1:Ocircumflexdotbelow 1:ocircumflexdotbelow 1:Ohornacute 1:ohornacute 1:Ohorngrave ' +
  '1:ohorngrave 1:Ohornhookabove 1:ohornhookabove 1:Ohorntilde 1:ohorntilde 1:Ohorndotbelow 1:ohorndotbelow ' +
  '1:Udotbelow 1:udotbelow 1:Uhookabove 1:uhookabove 1:Uhornacute 1:uhornacute 1:Uhorngrave 1:uhorngrave ' +
  '1:Uhornhookabove 1:uhornhookabove 1:Uhorntilde 1:uhorntilde 1:Uhorndotbelow 1:uhorndotbelow 1:Ygrave ' +
  '1:ygrave 1:Ydotbelow 1:ydotbelow 1:Yhookabove 1:yhookabove 1:Ytilde 1:ytilde 7d:enspace 9:zerowidthspace ' +
  '1:afii61664 :zerowidthnonjoiner 1:afii301 1:afii299 1:afii300 1:hyphentwo 2:figuredash 1:endash 1:emdash ' +
  '1:afii00208 :horizontalbar 1:dblverticalbar 1:dbllowline :underscoredbl 1:quoteleft 1:quoteright ' +
  '1:quotesinglbase 1:quoteleftreversed :quotereversed 1:quotedblleft 1:quotedblright 1:quotedblbase 2:dagger ' +
  '1:daggerdbl 1:bullet 2:onedotenleader 1:twodotenleader :twodotleader 1:ellipsis 6:afii61573 1:afii61574 ' +
  '1:afii61575 2:perthousand 2:minute 1:second 2:primereversed 4:guilsinglleft 1:guilsinglright 1:referencemark ' +
  '1:exclamdbl 2:overline 4:asterism 2:fraction 18:zerosuperior 4:foursuperior 1:fivesuperior 1:sixsuperior ' +
  '1:sevensuperior 1:eightsuperior 1:ninesuperior 1:plussuperior 2:equalsuperior 1:parenleftsuperior ' +
  '1:parenrightsuperior 1:nsuperior 1:zeroinferior 1:oneinferior 1:twoinferior 1:threeinferior 1:fourinferior ' +
  '1:fiveinferior 1:sixinferior 1:seveninferior 1:eightinferior 1:nineinferior 4:parenleftinferior ' +
  '1:parenrightinferior j:colonmonetary :colonsign 1:cruzeiro 1:franc 1:afii08941 :lira 3:peseta 2:won ' +
  '1:afii57636 :newsheqelsign :sheqel :sheqelhebrew 1:dong 1:Euro :euro 2f:centigrade 2:afii61248 :careof ' +
  '4:fahrenheit 8:Ifraktur 2:afii61289 :lsquare 3:afii61352 :numero 2:weierstrass 4:Rfraktur 2:prescription ' +
  '3:telephone 1:trademark 4:Ohm :Omega 5:angstrom 3:estimated 7:aleph u:onethird 1:twothirds 7:oneeighth ' +
  '1:threeeighths 1:fiveeighths 1:seveneighths 2:Oneroman 1:Tworoman 1:Threeroman 1:Fourroman 1:Fiveroman ' +
  '1:Sixroman 1:Sevenroman 1:Eightroman 1:Nineroman 1:Tenroman 1:Elevenroman 1:Twelveroman 5:oneroman ' +
  '1:tworoman 1:threeroman 1:fourroman 1:fiveroman 1:sixroman 1:sevenroman 1:eightroman 1:nineroman 1:tenroman ' +
  '1:elevenroman 1:twelveroman l:arrowleft 1:arrowup 1:arrowright 1:arrowdown 1:arrowboth 1:arrowupdn ' +
  '1:arrowupleft 1:arrowupright 1:arrowdownright 1:arrowdownleft f:arrowupdnbse :arrowupdownbase ' +
  'd:carriagereturn 7:harpoonleftbarbup 4:harpoonrightbarbup 4:arrowrightoverleft 1:arrowupleftofdown ' +
  '1:arrowleftoverright 7:arrowleftdblstroke 2:arrowrightdblstroke 1:arrowdblleft :arrowleftdbl 1:arrowdblup ' +
  '1:arrowdblright :dblarrowright 1:arrowdbldown 1:arrowdblboth :dblarrowleft a:pageup 1:pagedown ' +
  '1:arrowdashleft 1:arrowdashup 1:arrowdashright 1:arrowdashdown 1:arrowtableft 1:arrowtabright ' +
  '1:arrowleftwhite 1:arrowupwhite 1:arrowrightwhite 1:arrowdownwhite 1:capslock m:forall :universal ' +
  '2:partialdiff 1:existential :thereexists 2:emptyset 1:Delta :increment 1:gradient :nabla 1:element ' +
  '1:notelement :notelementof 2:suchthat 1:notcontains 3:product 2:summation 1:minus 1:minusplus ' +
  '2:divisionslash 2:asteriskmath 2:bulletoperator 1:radical 3:proportional 1:infinity 1:orthogonal :rightangle ' +
  '1:angle 3:divides 2:parallel 1:notparallel 1:logicaland 1:logicalor 1:intersection 1:union 1:integral ' +
  '1:dblintegral 2:contourintegral 6:therefore 1:because 1:ratio 1:proportion 5:similar :tildeoperator ' +
  '1:reversedtilde 6:asymptoticallyequal 2:approximatelyequal :congruent 3:approxequal 4:allequal 4:approaches ' +
  '1:geometricallyequal 1:approxequalorimage 1:imageorapproximatelyequal d:notequal 1:equivalence ' +
  '1:notidentical 2:lessequal 1:greaterequal 1:lessoverequal 1:greateroverequal 3:muchless 1:muchgreater ' +
  '3:notless 1:notgreater 1:notlessnorequal 1:notgreaternorequal 1:lessorequivalent 1:greaterorequivalent ' +
  '3:lessorgreater 1:greaterorless 2:notgreaternorless 1:precedes 1:succeeds 5:notprecedes 1:notsucceeds ' +
  '1:propersubset :subset 1:propersuperset :superset 1:notsubset 1:notsuperset 1:reflexsubset :subsetorequal ' +
  '1:reflexsuperset :supersetorequal 3:subsetnotequal 1:supersetnotequal a:circleplus :pluscircle 1:minuscircle ' +
  '1:circlemultiply :timescircle 2:circleot a:tackleft 1:tackdown 1:perpendicular q:righttriangle 6:dotmath ' +
  '9:curlyor 1:curlyand b:lessequalorgreater 1:greaterequalorless j:ellipsisvertical k:house e:revlogicalnot ' +
  'g:integraltp 1:integralbt 8:angleleft 1:angleright 6x:visiblespace 9p:upblock 4:dnblock 4:block 4:lfblock ' +
  '4:rtblock 1:ltshade 1:shade 1:dkshade d:filledbox 1:H22073 9:H18543 1:H18551 1:filledrect 6:triagup ' +
  '8:triagrt 2:triagdn 8:triaglf 6:lozenge 1:circle 4:H18533 9:invbullet 1:invcircle d:openbullet 2c:smileface ' +
  '1:invsmileface 1:sun 4:female 2:male u:spade 3:club 2:heart 1:diamond 4:musicalnote 1:musicalnotedbl 15zp:ff ' +
  '1:fi 1:fl 1:ffi 1:ffl';

const table = (chars: string): string[] => {
  const out: string[] = new Array<string>(256).fill('');
  for (let i = 0; i < chars.length; i++) if (chars[i] !== '\0') out[32 + i] = chars[i];
  return out;
};
const decoded = (label: string): string[] => {
  const decoder = new TextDecoder(label);
  return Array.from({ length: 256 }, (_, i) => (i < 32 ? '' : decoder.decode(new Uint8Array([i]))));
};

const made = new Map<string, string[]>();
export type EncodingName = 'WinAnsiEncoding' | 'MacRomanEncoding' | 'StandardEncoding' | 'Symbol';

/** For each of the 256 codes its letter; '' when there is none. */
export function encoding(name: EncodingName): string[] {
  let e = made.get(name);
  if (!e) {
    e = name === 'WinAnsiEncoding' ? decoded('windows-1252')
      : name === 'MacRomanEncoding' ? decoded('macintosh')
      : table(name === 'Symbol' ? SYMBOL : STANDARD);
    made.set(name, e);
  }
  return e;
}

let names: Map<string, string> | null = null;

/** The letter of a glyph name ("eacute", "uni0416", "u1F600", "a.alt", "f_i"); '' when unknown. */
export function letterOf(glyph: string): string {
  if (!names) {
    names = new Map();
    let code = 0;
    for (const entry of NAMES.split(' ')) {
      const at = entry.indexOf(':');
      if (at > 0) code += parseInt(entry.slice(0, at), 36);
      names.set(entry.slice(at + 1), String.fromCodePoint(code));
    }
  }
  const name = glyph.split('.')[0];
  if (/^[A-Za-z]$/.test(name)) return name;
  const known = names.get(name);
  if (known !== undefined) return known;
  const uni = /^uni((?:[0-9A-F]{4})+)$/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  if (uni) {
    const codes = name.startsWith('uni') ? uni[1].match(/.{4}/g) ?? [] : [uni[1]];
    return codes.map((c) => parseInt(c, 16)).filter((c) => c < 0x110000 && (c < 0xd800 || c > 0xdfff)).map((c) => String.fromCodePoint(c)).join('');
  }
  // The large signs of TeX: "radicalbigg", "parenleftBig", "summationdisplay".
  const stem = /^([a-z]{4,}?)(bigg?|Bigg?|text|display|tp|bt|ex|mid)$/.exec(name)?.[1];
  if (stem && names.has(stem)) return names.get(stem) as string;
  return name.includes('_') ? name.split('_').map(letterOf).join('') : '';
}
