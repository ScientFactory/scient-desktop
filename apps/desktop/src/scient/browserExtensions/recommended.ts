/**
 * Extensions the menu offers before anyone has added them. Any other comes from the Chrome Web
 * Store; these are only named here, and install the same way.
 */
export const RECOMMENDED_EXTENSIONS: ReadonlyArray<{ readonly id: string; readonly name: string }> =
  [
    { id: "eimadpbcbfnmbkopoojfekhnkhdbieeh", name: "Dark Reader" },
    { id: "ddkjiahejlhfcafbddmgiahcphecmpfh", name: "uBlock Origin Lite" },
    { id: "ekhagklcjbdpajgpjgmbionohlpdbjgc", name: "Zotero Connector" },
    { id: "iplffkdpngmdjhlpjmppncnlhomiipha", name: "Unpaywall" },
    { id: "ldipcbpaocekfooobnbcddclnhejkcpn", name: "Google Scholar Button" },
    { id: "dahenjhkoodjbpjheillcadbppiidmhp", name: "Google Scholar PDF Reader" },
    { id: "lkoeejijapdihgbegpljiehpnlkadljb", name: "LibKey Nomad" },
    { id: "dagcmkpagjlhakfdhnbomgmjdpkdklff", name: "Mendeley Web Importer" },
    { id: "aapbdbdomjkkjkaonfhkkikfgjllcleb", name: "Google Translate" },
    { id: "oldceeleldhonbafppcapldpdifcinji", name: "LanguageTool" },
  ];
