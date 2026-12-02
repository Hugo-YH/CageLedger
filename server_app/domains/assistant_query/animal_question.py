"""Recognize explicit animal headcount questions and their source choices."""

import re

from .animal_species import requested_species

ANIMAL_SOURCES = {
    "cage_map": ("笼位图", "笼位台账"),
    "quantity_sheets": ("数量统计表", "数量台账", "统计表"),
}
SOURCE_WORD = "(?:" + "|".join(name for names in ANIMAL_SOURCES.values() for name in names) + ")"
SOURCE_QUALIFIER = re.compile(
    rf"(?:(?:请|那(?:就)?)?\s*(?:按|根据|以|用|从)\s*(?:最近(?:一次)?的?|最新的?)?\s*{SOURCE_WORD}"
    r"(?:为准|统计|查(?:看)?|看|显示)?\s*[,，:：]?)"
)
SOURCE_REPLY = re.compile(rf"(?:最近(?:一次)?的?|最新的?)?\s*{SOURCE_WORD}(?:为准|吧|呢)?")
SUBJECT_SUFFIX = r"(?:教授|老师|博士|先生|女士)?(?:的)?(?:课题组|研究组|团队|组)?"
HEADCOUNT = re.compile(
    rf"(?:请问|帮我(?:查一下|查|看看)|查一下)?\s*(?P<person>[\u3400-\u9fff]{{2,6}}?)\s*"
    rf"(?P<suffix>{SUBJECT_SUFFIX})\s*(?:的)?(?:目前|现在|当前)?\s*(?:一共|共|还)?"
    r"(?:在养(?:的)?|养了|养着|饲养了|现有|有)\s*(?:多少|几)\s*只?\s*(?P<animal>[\u3400-\u9fffA-Za-z_ -]{0,24})"
)
COUNT_TERM = re.compile(r"(?:多少|几)\s*只\s*([\u3400-\u9fffA-Za-z_ -]{1,24})\s*[，,？?。！!]*$")


def animal_source(text):
    matches = [code for code, names in ANIMAL_SOURCES.items() if any(name in text for name in names)]
    return matches[0] if len(matches) == 1 else None


def source_reply(question):
    text = question.strip().rstrip("。！？?!").strip()
    if SOURCE_QUALIFIER.sub("", text).strip() in ("", "吧", "呢") or SOURCE_REPLY.fullmatch(text):
        return animal_source(text)
    return None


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
    if person.endswith(("房", "室", "区", "中心", "项目", "楼")) or re.search(
        r"昨天|上月|本月|目前|现在|当前|今天|饲养间|笼位|合计|所有|总共|该组|哪个|全院|我们|全站|这个|那个|这些|上述",
        person,
    ):
        return None
    # A species, an explicit source, or 姓名组 makes the targeted phrase unambiguous.
    if species or source or suffix.endswith(("组", "团队")):
        return person, species, source
    return None
