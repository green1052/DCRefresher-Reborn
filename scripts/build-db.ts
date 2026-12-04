/// <reference types="bun" />
import ky from "ky";
import {type AsnResponse, type CountryResponse, Reader} from "mmdb-lib";
import {long2ip, Netmask} from "netmask";
import {candidateKey, encodeIpData, type IpCandidate} from "../core/ipdb";
import type {BanList} from "../core/storage/types";
import {isRecord} from "../utils/misc";

/** IP DB 후보 계산 (build-db.ts). */

/** /16마다 후보는 이만큼까지. 가장 큰 후보 말고는 대역의 1% 이상을 차지해야 남는다. */
const MAX_CANDIDATES = 8;
const MIN_SHARE = 65536 / 100;

/** Intl 이름이 길거나 국내에서 덜 쓰는 표기인 것만. */
const COUNTRY_NAME_OVERRIDES: Record<string, string> = {HK: "홍콩", MO: "마카오", AU: "호주"};

/** IPv4 주소 구간 [start, end]와 그 값. 목록은 start 순이고 겹치지 않는다. */
interface Range<T> {
    start: number;
    end: number;
    value: T;
}

interface Asn {
    asn: number;
    org: string;
}

// ===== 대역별 후보 =====

const regionName = new Intl.DisplayNames(["ko"], {type: "region"});

/** 한 주소 구간의 후보. 보여 줄 것이 없으면 undefined다. */
const candidateOf = (kisa: Map<number, string>, asn: Asn | undefined, iso: string | undefined, vpn: boolean): IpCandidate | undefined => {
    // 한국은 국가를 생략하고 기관명만. KISA 이름이 있으면 그것으로.
    if (iso === "KR") {
        const org = (asn && kisa.get(asn.asn)) ?? asn?.org;
        return org ? {org, vpn} : undefined;
    }
    // 국가를 모르면 배지가 한국처럼 보이므로 VPN일 때만 기관명으로 남긴다.
    if (!iso) return vpn && asn?.org ? {org: asn.org, vpn} : undefined;

    const country = COUNTRY_NAME_OVERRIDES[iso] ?? regionName.of(iso) ?? iso;
    // 해외는 국가만. 일본, 중국, VPN은 기관명도 보여 준다.
    return iso === "JP" || iso === "CN" || vpn ? {org: asn?.org, country, vpn} : {country, vpn};
};

/** 정렬된 구간 목록을 앞으로만 훑는 커서. at에 걸친 값과, 값이 바뀌는 다음 주소를 준다. */
const cursor = <T>(ranges: Range<T>[]) => {
    let index = 0;
    return (at: number): { value?: T; next: number } => {
        while (index < ranges.length && ranges[index]!.end < at) index++;
        const range = ranges[index];
        if (!range) return {next: Infinity};
        return range.start <= at ? {value: range.value, next: range.end + 1} : {next: range.start};
    };
};

/** /16 대역(a*256+b, 오름차순) → 유력한 순 후보. 세 출처 값이 같은 구간씩 건너뛰며 주소 수를 센다. */
const buildCandidates = (asns: Range<Asn>[], countries: Range<string>[], vpns: Range<true>[], kisa: Map<number, string>): Map<number, IpCandidate[]> => {
    const atAsn = cursor(asns);
    const atCountry = cursor(countries);
    const atVpn = cursor(vpns);

    const counts = new Map<number, Map<string, { candidate: IpCandidate; addresses: number }>>();

    for (let at = 0; at <= 0xffffffff;) {
        const asn = atAsn(at);
        const country = atCountry(at);
        const vpn = atVpn(at);
        const prefix = Math.floor(at / 65536);
        // /16 경계에서도 끊는다.
        const end = Math.min(asn.next, country.next, vpn.next, (prefix + 1) * 65536) - 1;

        const candidate = candidateOf(kisa, asn.value, country.value, vpn.value === true);
        if (candidate) {
            const byCandidate = counts.get(prefix) ?? new Map();
            counts.set(prefix, byCandidate);
            const key = candidateKey(candidate);
            const entry = byCandidate.get(key);
            if (entry) entry.addresses += end - at + 1;
            else byCandidate.set(key, {candidate, addresses: end - at + 1});
        }

        at = end + 1;
    }

    // 주소 순으로 훑었으므로 대역은 이미 오름차순이다.
    return new Map([...counts].map(([prefix, byCandidate]) => [
        prefix,
        [...byCandidate.values()]
            .sort((a, b) => b.addresses - a.addresses)
            .filter(({addresses}, index) => index === 0 || addresses >= MIN_SHARE)
            .slice(0, MAX_CANDIDATES)
            .map(({candidate}) => candidate)
    ]));
};

// ===== ban.json =====

/** 손으로 고치는 파일이라 형식을 검사한다. 아이디는 앞뒤 공백, 빈 값, 중복을 빼고, 갤러리와 아이디를 정렬해 diff를 안정시킨다. */
const normalizeBans = (data: unknown): BanList => {
    if (!isRecord(data)) throw new Error("ban.json은 갤러리 → 아이디 목록 객체여야 합니다.");

    return Object.fromEntries(Object.keys(data).sort().map((gallery) => {
        const uids = data[gallery];
        if (!Array.isArray(uids) || !uids.every((uid): uid is string => typeof uid === "string")) throw new Error(`ban.json의 "${gallery}"가 문자열 목록이 아닙니다.`);
        return [gallery, [...new Set(uids.map((uid) => uid.trim()).filter(Boolean))].sort()];
    }));
};


/** KISA 기관명을 IP 배지에 맞게 줄인다 (build-db.ts). */

/** 널리 쓰는 이름이 따로 있는 기관 (법인 표기를 뺀 이름 → 표시 이름). */
const PRESETS: Record<string, string> = {
    에스케이텔레콤: "SKT",
    엘지유플러스: "LG U+",
    네이트커뮤니케이션즈: "네이트",
    한국방송공사: "KBS",
    문화방송: "MBC",
    에스비에스: "SBS",
    와이티엔: "YTN",
    한국경제티브이: "한국경제TV",
    매일경제신문사: "매일경제",
    조선일보사: "조선일보",
    브로드밴드아이디씨: "브로드밴드IDC",
    호스트웨이아이디씨: "호스트웨이IDC",
    씨디네트웍스: "CDNetworks",
    케이아이엔엑스: "KINX",
    케이디디아이코리아: "KDDI코리아",
    "카카오 엔터프라이즈": "카카오엔터프라이즈",
    삼성에스디에스: "삼성SDS",
    엘지씨엔에스: "LG CNS",
    케이티앤지: "KT&G",
    포스코디엑스: "포스코DX",
    신세계아이앤씨: "신세계I&C",
    신한디에스: "신한DS",
    해성디에스: "해성DS",
    하나금융티아이: "하나금융TI",
    "하나금융티아이 전자문서센터": "하나금융TI",
    우리에프아이에스: "우리FIS",
    오씨아이정보통신: "OCI정보통신",
    쌍용씨앤이: "쌍용C&E",
    한전케이피에스: "한전KPS",
    씨엔씨티에너지: "CNCITY에너지",
    에이치엠엠: "HMM",
    에스알: "SR",
    엔디에스: "NDS",
    엔씨: "NC",
    "에쓰-오일": "S-OIL",
    에치와이: "hy",
    와이케이케이한국: "YKK코리아",
    디비아이엔씨: "DB Inc.",
    디비증권: "DB증권",
    비바리퍼블리카: "토스",
    "지에스리테일 홈쇼핑": "GS홈쇼핑",
    "삼일 회계법인": "삼일회계법인",
    "김장 법률사무소": "김앤장",
    국민은행: "KB국민은행",
    중소기업은행: "IBK기업은행",
    한국산업은행: "산업은행",
    한국스탠다드차타드은행: "SC제일은행",
    아이엠뱅크: "iM뱅크",
    아이엠증권: "iM증권",
    비씨카드: "BC카드",
    케이비라이프생명보험: "KB라이프",
    신한라이프생명보험: "신한라이프",
    현대해상화재보험: "현대해상",
    케이알투자증권: "KR투자증권",
    케이에스넷: "KSNET",
    케이엘넷: "KL-Net",
    케이씨티시: "KCTC",
    엠지신용정보: "MG신용정보",
    에프앤유신용정보: "F&U신용정보",
    신용협동조합중앙회: "신협중앙회",
    상호저축은행중앙회: "저축은행중앙회",
    농협중앙회유통전산센터: "농협",
    "한국거래소 서울사옥": "한국거래소",
    금융감독원: "금감원",
    한국철도공사: "코레일",
    한국전력공사: "한전",
    한국수력원자력: "한수원",
    국민건강보험공단: "건보공단",
    국민연금공단: "국민연금",
    건강보험심사평가원: "심평원",
    한국자산관리공사: "캠코",
    대한무역투자진흥공사: "KOTRA",
    서울주택도시개발공사: "SH",
    경기주택도시공사: "GH",
    주택도시보증공사: "HUG",
    한국주택금융공사: "HF",
    인천국제공항공사: "인천공항",
    한국농수산식품유통공사: "aT",
    서울올림픽기념국민체육진흥공단: "국민체육진흥공단",
    중앙선거관리위원회: "중앙선관위",
    과학기술정보통신부: "과기정통부",
    식품의약품안전처: "식약처",
    국가정보자원관리원: "국정자원",
    한국인터넷진흥원: "KISA",
    한국지능정보사회진흥원: "NIA",
    정보통신산업진흥원: "NIPA",
    정보통신기획평가원: "IITP",
    한국교육학술정보원: "KERIS",
    한국콘텐츠진흥원: "콘진원",
    한국대학교육협의회: "대교협",
    한국과학기술정보연구원: "KISTI",
    한국전자통신연구원: "ETRI",
    한국과학기술연구원: "KIST",
    기초과학연구원: "IBS",
    한국과학기술원: "KAIST",
    광주과학기술원: "GIST",
    울산과학기술원: "UNIST",
    대구경북과학기술원: "DGIST",
    한국에너지공과대학교: "켄텍",
    과학기술연합대학원대학교: "UST",
    부산외국어대학교: "부산외대",
    한국외국어대학교: "한국외대",
    서울과학기술대학교: "서울과기대",
    한국기술교육대학교: "한기대",
    한국방송통신대학교: "방송대",
    "국립대학법인 인천대학교": "인천대",
    연세대학교원주세브란스기독병원: "원주세브란스",
    "러슬러채드윅파원데이션 채드윅송도국제학교": "채드윅송도국제학교",
    노스런던컬리지에잇스쿨제주: "NLCS 제주",
    인스파이어인티그레이티리조트: "인스파이어 리조트"
};

/** 앞부분의 한글 약자 → 영문. 긴 것부터 맞춘다 (케이티에이치씨엔이 케이티보다 먼저). */
const PREFIXES = Object.entries({
    케이티에이치씨엔: "KT HCN",
    엔에이치엔: "NHN",
    아이비케이: "IBK",
    에이치디씨: "HDC",
    에스비아이: "SBI",
    에이아이지: "AIG",
    에이아이에이: "AIA",
    제이더블유: "JW",
    에스케이: "SK",
    케이디비: "KDB",
    비엔케이: "BNK",
    엔에이치: "NH",
    에이치디: "HD",
    에이치엘: "HL",
    에이비엘: "ABL",
    오에스비: "OSB",
    씨엠비: "CMB",
    엘지: "LG",
    케이티: "KT",
    씨제이: "CJ",
    케이비: "KB",
    지에스: "GS",
    엘에스: "LS",
    제이티: "JT",
    에스엠: "SM",
    케이지: "KG"
}).sort(([a], [b]) => b.length - a.length);

const RULES: [RegExp, string][] = [
    [/전북특별자치도/g, "전북"],
    [/강원특별자치도/g, "강원"],
    [/제주특별자치도/g, "제주"],
    [/세종특별자치시/g, "세종시"],
    [/특별시|광역시/g, "시"],
    [/경상북도/g, "경북"],
    [/경상남도/g, "경남"],
    [/전라북도/g, "전북"],
    [/전라남도/g, "전남"],
    [/충청북도/g, "충북"],
    [/충청남도/g, "충남"],
    [/^경기도(.+교육지원청)$/, "$1"],
    [/여자대학교/g, "여대"],
    [/대학교(?!육)/g, "대"],
    [/교육대$/, "교대"],
    [/공과대$/, "공대"],
    [/^국립(.+대)$/, "$1"],
    [/생명보험$/, "생명"],
    [/손해보험$/, "손보"]
];

const LEGAL_FORMS = /주식회사|유한회사|유한책임회사|㈜|재단법인|사단법인|\([^)]*\)/g;

const shortenOrg = (name: string): string => {
    const base = name.replace(LEGAL_FORMS, "").replace(/\s+/g, " ").trim();
    if (!base) return name;

    // 기관 이름이 constructor, toString이면 프로토타입의 함수가 잡힌다.
    if (Object.hasOwn(PRESETS, base)) return PRESETS[base]!;

    const prefix = PREFIXES.find(([from]) => base.startsWith(from));
    const withPrefix = prefix ? prefix[1] + base.slice(prefix[0].length) : base;

    return RULES.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), withPrefix);
};

/** IP, 밴 DB 만들기. 워크플로(db.yml)가 db/ 폴더를 data 브랜치로 올린다. */

const OUT_DIR = "db";

/** MaxMind 데이터가 이보다 오래되면 만들지 않는다 (ms). */
const MAX_MMDB_AGE = 45 * 86_400_000;

const MMDB_URL = (edition: string): string => `https://github.com/green1052/maxmind-geoip2/raw/master/dist/${edition}/${edition}.mmdb`;
const VPN_URL = "https://raw.githubusercontent.com/X4BNet/lists_vpn/refs/heads/main/ipv4.txt";
const KISA_URL = "https://xn--3e0bx5euxnjje69i70af08bea817g.xn--3e0b707e/jsp/business/management/asList.jsp";

// ===== 입력 =====

/** MMDB의 IPv4 전체를 주소 순으로. 라이브러리에 순회가 없어 네트워크 끝으로 건너뛰며 조회한다. */
const readMmdb = async <T, V>(edition: string, pick: (record: T) => V | undefined): Promise<Range<V>[]> => {
    // 수많은 네트워크가 같은 레코드(국가, ASN)를 가리킨다. 디코더 캐시를 주면 같은 디코드를 되풀이하지 않는다.
    const reader = new Reader<T & object>(Buffer.from(await ky.get(MMDB_URL(edition)).arrayBuffer()), {cache: new Map()});
    // 미러가 갱신을 멈추면 크기 검사로는 알 수 없고, 낡은 데이터가 새 버전으로 계속 올라간다. GeoLite는 일주일에 두 번 나온다.
    const age = Date.now() - reader.metadata.buildEpoch.getTime();
    if (age > MAX_MMDB_AGE) throw new Error(`${edition}가 ${Math.floor(age / 86_400_000)}일 전 데이터입니다. 미러가 갱신되는지 확인하세요.`);
    const ranges: Range<V>[] = [];

    for (let start = 0; start <= 0xffffffff;) {
        const [record, prefixLength] = reader.getWithPrefixLength(long2ip(start));
        const end = start + 2 ** (32 - prefixLength) - 1;
        const value = record ? pick(record) : undefined;
        if (value !== undefined) ranges.push({start, end, value});
        start = end + 1;
    }

    return ranges;
};

const readVpns = async (): Promise<Range<true>[]> =>
    (await ky.get(VPN_URL).text())
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((cidr) => new Netmask(cidr))
        .map((network): Range<true> => ({start: network.netLong, end: network.netLong + network.size - 1, value: true}))
        .sort((a, b) => a.start - b.start);

/** AS 번호 → KISA 한글 기관명 (줄인 이름). */
const readKisa = async (): Promise<Map<number, string>> => {
    const html = await ky.get(KISA_URL).text();
    return new Map(Array.from(html.matchAll(/<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>AS(\d+)<\/td>/g), ([, org, asn]) => [Number(asn), shortenOrg(org!.trim())]));
};

// ===== 실행 =====

const [countries, asns, vpns, kisa] = await Promise.all([
    readMmdb<CountryResponse, string>("GeoLite2-Country", (record) => record.country?.iso_code ?? record.registered_country?.iso_code),
    readMmdb<AsnResponse, Asn>("GeoLite2-ASN", (record) => ({asn: record.autonomous_system_number, org: record.autonomous_system_organization})),
    readVpns(),
    readKisa()
]);

// 출처가 깨졌거나 모양이 바뀌면 멈춘다. 워크플로가 실패하면 data 브랜치는 이전 DB 그대로다.
if (asns.length < 100_000 || countries.length < 100_000) throw new Error("MaxMind 데이터가 너무 작습니다.");
if (vpns.length < 10_000) throw new Error(`VPN 목록이 너무 작습니다: ${vpns.length}`);
if (kisa.size < 500) throw new Error(`KISA 목록을 읽지 못했습니다: ${kisa.size}`);

const candidates = buildCandidates(asns, countries, vpns, kisa);
if (candidates.size < 40_000) throw new Error(`대역이 너무 적습니다: ${candidates.size}`);

// 분까지 넣는다. 날짜만 쓰면 같은 날 다시 만든 DB(ban.json 수정 등)를 확장이 같은 버전으로 보고 받지 않는다.
const version = new Date().toISOString().slice(0, 16);
const ip = JSON.stringify({...encodeIpData(candidates), version});
await Bun.write(`${OUT_DIR}/ip.json`, ip);
await Bun.write(`${OUT_DIR}/version`, version);

const banFile = Bun.file(`${OUT_DIR}/ban.json`);
const bans = (await banFile.exists()) ? normalizeBans(await banFile.json()) : undefined;
if (bans) await Bun.write(banFile, JSON.stringify(bans));

const listSizes = [...candidates.values()].map((list) => list.length);
console.log(
    `prefixes=${candidates.size} maxCandidates=${listSizes.reduce((max, n) => Math.max(max, n), 0)} kisa=${kisa.size} vpnRanges=${vpns.length} ip=${ip.length}` +
    (bans ? ` banGalleries=${Object.keys(bans).length} banUids=${Object.values(bans).reduce((sum, uids) => sum + uids.length, 0)}` : "")
);
