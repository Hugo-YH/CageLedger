"""Recognize explicit animal and cage count questions and their source choices."""

import re

from server_app.domains.intake.animal_species import ALIASES, requested_species

SPECIES_TERMS = re.compile(
    "|".join(
        rf"(?<![a-z0-9_]){re.escape(term)}(?![a-z0-9_])" if term.isascii() else re.escape(term)
        for term in sorted(ALIASES, key=len, reverse=True)
    ),
    re.IGNORECASE | re.ASCII,
)

ANIMAL_SOURCES = {
    "cage_map": ("笼位图", "笼位台账", "笼图", "图上", "图里"),
    "quantity_sheets": (
        "数量统计月表",
        "数量统计表",
        "数量月表",
        "数量表",
        "数量台账",
        "统计表",
        "月表",
        "表上",
        "表里",
    ),
}
SOURCE_WORD = "(?:" + "|".join(name for names in ANIMAL_SOURCES.values() for name in names) + ")"
SOURCE_QUALIFIER = re.compile(
    rf"(?:(?:请|那(?:就)?)?\s*(?:按|根据|以|用|从)\s*(?:最近(?:一次)?的?|最新的?)?\s*{SOURCE_WORD}"
    r"(?:为准|统计|查(?:看)?|看|显示)?\s*[,，:：]?)"
)
SOURCE_REPLY = re.compile(rf"(?:最近(?:一次)?的?|最新的?)?\s*{SOURCE_WORD}(?:为准|吧|呢)?")
SUBJECT_SUFFIX = r"(?:教授|老师|博士|先生|女士)?(?:的)?(?:课题组|研究组|团队|组)?"
PERSON_ROLE_WORD = r"(?:项目负责人|实验负责人|(?<![A-Za-z0-9._-])(?i:PI)(?![A-Za-z0-9._-]))"
PERSON_ROLE_ACTION = re.compile(rf"(?:那(?:就)?\s*)?(?:按|作为|只查)\s*{PERSON_ROLE_WORD}(?:来查|查(?:看)?|吧|呢)?")
HEADCOUNT = re.compile(
    rf"(?:请问|帮我(?:查一下|查|看看)|查一下)?\s*(?:{PERSON_ROLE_WORD}\s*[:：]?\s*)?"
    rf"(?P<person>[\u3400-\u9fff]{{2,6}}?)\s*(?P<suffix>{SUBJECT_SUFFIX})\s*"
    rf"(?:(?:作为|担任)\s*{PERSON_ROLE_WORD}\s*)?(?:的)?(?:目前|现在|当前)?\s*(?:一共|共|还)?"
    r"(?:在养(?:的)?|养了|养着|饲养了|现有|占用(?:了)?|用了|有)\s*(?:多少|几)\s*(?P<unit>只|(?:个\s*)?笼(?:位|子)?)?\s*"
    r"(?P<animal>[\u3400-\u9fffA-Za-z_ -]{0,24})"
)
COUNT_TERM = re.compile(r"(?:多少|几)\s*只\s*([\u3400-\u9fffA-Za-z_ -]{1,24})\s*[，,？?。！!]*$")
CAGE_QUANTITY = r"(?:(?:多少|几)\s*(?:个\s*)?笼(?!架|位图|位台账)(?:位|子)?|笼(?:位)?(?:总数|数量|数))"
ANIMAL_QUANTITY = r"(?:(?:多少|几)\s*只|(?:动物)?只数)"
METRIC_REPLY = re.compile(
    rf"(?:那(?:么|就)?|再)?\s*(?:换成|改(?:成|查|看)|查|看)?\s*(?:一共|总共)?\s*(?:有|占用(?:了)?|用了)?\s*"
    rf"(?P<metric>{CAGE_QUANTITY}|{ANIMAL_QUANTITY})\s*(?:呢|吧|啊|呀)?"
)
COMBINED_SUBJECT = re.compile(r"[\u3400-\u9fff]{2}(?:和|与|及|同|跟)[\u3400-\u9fff]{2}")
SUBJECT_REFERENCE = re.compile(r"(?:[他她它我你]们?(?:自己)?|[上前]面(?:提到的)?|[这那](?:里|边|个|些)|该|前者|后者)")
ROOM_HEADCOUNT_SUFFIX = re.compile(
    r"^\s*(?:号房?|房间?|屋里?|室|里|内|的|现在|目前|当前|今天|一共|总共|还|正在|实际|动物|\s)*"
    r"(?:在养|饲养|养着|养了|养(?=多少|几)|存栏|(?:还?有|几|多少)(?:多少|几)?[只笼])"
)


def mentioned_species(text):
    return {ALIASES[match[0].casefold()] for match in SPECIES_TERMS.finditer(text)}


def is_subject_reference(value):
    return bool(SUBJECT_REFERENCE.fullmatch(value))


def is_person_reference(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[他她]们?(?:自己)?(?:的?(?:课题组|研究组|组|团队))?", value))


def inherit_headcount_subject(question, person):
    """Offline fallback for an explicit reference to the last confirmed group."""
    text = SOURCE_QUALIFIER.sub("", question).strip(" ,，:：。！!？?").strip()
    reference = re.match(r"^(?:[他她]们?(?:的)?|[该这那](?:个)?)(?:课题组|研究组|团队|组)", text)
    if not reference:
        return None
    remainder = text[reference.end() :]
    source = animal_source(question)
    if parsed := recognize_headcount(f"{person}组{remainder}"):
        return parsed[1], source
    if species := requested_species(_animal_term(remainder.removeprefix("的"))):
        return species, source
    return None


def animal_source_choice(text):
    matches = {code for code, names in ANIMAL_SOURCES.items() if any(name in text for name in names)}
    if len(matches) > 1:
        selected, excluded = set(), set()
        for phrase in re.split(r"[，,。；;！？?!]", text):
            named = {code for code, terms in ANIMAL_SOURCES.items() if any(t in phrase for t in terms)}
            if len(named) == 1:
                if re.search(r"不(?:用|看|要|算|按|查)|别(?:用|看|算|按|查)|排除", phrase):
                    excluded.update(named)
                elif re.search(r"只(?:用|看|算|按|查)|为准", phrase):
                    selected.update(named)
        choice = (selected or matches) - excluded
        if len(choice) == 1:
            return choice.pop(), False
    both = len(matches) == 2 or bool(re.search(r"两(?:个|种|套)(?:口径|来源)", text))
    return (next(iter(matches)) if len(matches) == 1 and not both else None), both


def animal_source(text):
    return animal_source_choice(text)[0]


def explicit_person_roles(text):
    return {"owner" if match[0] == "实验负责人" else "pi" for match in re.finditer(PERSON_ROLE_WORD, text)}


def explicit_person_role(text, person=None):
    roles = explicit_person_roles(text)
    if roles:
        return next(iter(roles)) if len(roles) == 1 else None
    if person and re.search(
        rf"{re.escape(person)}\s*(?:教授|老师|博士|先生|女士)?\s*(?:的)?\s*(?:课题组|研究组|团队|组)", text
    ):
        return "pi"
    return None


def person_role_reply(question):
    text = question.strip().rstrip("。！？?!").strip()
    return explicit_person_role(text) if PERSON_ROLE_ACTION.fullmatch(text) else None


def source_reply(question):
    text = question.strip().rstrip("。！？?!").strip()
    text = re.sub(r"^(?:那(?:么|就)?)?(?:只(?:看|查|算)|换成|换到|改看|改查)\s*", "", text)
    if text in {"表上呢", "表上", "表里的呢", "表里呢"}:
        return "quantity_sheets"
    if SOURCE_QUALIFIER.sub("", text).strip() in ("", "吧", "呢") or SOURCE_REPLY.fullmatch(text):
        return animal_source(text)
    return None


def explicit_count_metric(question):
    cages = bool(re.search(CAGE_QUANTITY, question))
    animals = bool(re.search(ANIMAL_QUANTITY, question))
    if cages == animals:
        return None
    return "cages" if cages else "animals"


def count_metric_reply(question):
    match = METRIC_REPLY.fullmatch(question.strip().rstrip("。！？?!").strip())
    return explicit_count_metric(match["metric"]) if match else None


def selected_count_metric(question):
    text = re.sub(r"^(?:(?:选中|刚才|上面)的)?这(?:张(?:数量统计表|表)?|条(?:记录)?)(?:的)?\s*", "", question)
    return count_metric_reply(text)


def _animal_term(text):
    return text.strip().rstrip("啊吗呢呀").strip()


def count_term(question):
    match = COUNT_TERM.search(SOURCE_QUALIFIER.sub("", question))
    if not match:
        return None
    term = _animal_term(match.group(1))
    animal, _, _ = term.partition("在")
    return animal.strip() if requested_species(animal) else term


def recognize_headcount(question):
    """Handle a narrow, unambiguous form locally, including '姓名组…几只兔子'."""
    source = animal_source(question)
    text = SOURCE_QUALIFIER.sub("", question).strip(" ,，:：。！!？?").strip()
    match = HEADCOUNT.fullmatch(text)
    if not match:
        return None
    person, suffix, animal = match.group("person", "suffix", "animal")
    term = _animal_term(animal)
    species = requested_species(term)
    if term and term not in {"动物", "实验动物"} and species is None:
        return None
    if (
        is_subject_reference(person)
        or COMBINED_SUBJECT.search(person)
        or person.endswith(("房", "室", "区", "中心", "项目", "楼"))
        or re.search(
            r"昨天|上月|本月|目前|现在|当前|今天|饲养间|笼位|合计|所有|总共|该组|哪个|全院|我们|全站|这个|那个|这些|上述",
            person,
        )
    ):
        return None
    if match["unit"] or term or source or explicit_person_role(text) or suffix.endswith(("组", "团队")):
        return person, species, source
    return None
