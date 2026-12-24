import { T, useGT, useMessages } from "gt-react";
import {
  scientSourceCategoryCounts,
  scientSourceCollectionMemberIds,
  scientSourceTagCounts,
  scientSourceTagKey,
  scientSourceTopicKey,
} from "@scientfactory/scient-sources";
import type { ScientSourcesOverviewResult } from "@t3tools/contracts/scientSources";
import {
  ChevronRightIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderIcon,
  HashIcon,
  LayersIcon,
  ListFilterIcon,
  SearchIcon,
  ShapesIcon,
  StarIcon,
  TagIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { readingArrowKey } from "../bidi/readingArrowKey";
import { collectionIndent, orderedCollections } from "./collectionTree";
import { LIBRARY_LABELS } from "./libraryLabels";
import { SCIENT_SOURCE_STUDY_DESIGN_LABELS, SCIENT_SOURCE_TYPE_LABELS } from "./sourceLabels";
import type { SourcesNameRequest } from "./SourcesNameDialog";
import type { SourcesOrganize } from "./useSourcesOrganize";

type SourceSummary = ScientSourcesOverviewResult["records"][number];

const ALL = "all";

function Count(props: { readonly value: number }) {
  return (
    <span className="ms-auto shrink-0 ps-3 text-xs text-muted-foreground tabular-nums">
      {props.value}
    </span>
  );
}

function SubmenuValue(props: { readonly children: string }) {
  return (
    <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground">
      {props.children}
    </span>
  );
}

function TagChoices(props: {
  readonly organize: SourcesOrganize;
  readonly tags: ReadonlyArray<{ readonly tag: string; readonly count: number }>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const selected = new Set((props.organize.filter.tags ?? []).map(scientSourceTagKey));
  const needle = query.trim().toLocaleLowerCase();
  const visible = props.tags
    .filter((entry) => !needle || entry.tag.toLocaleLowerCase().includes(needle))
    .slice(0, 50);
  return (
    <>
      {props.tags.length > 8 ? (
        <MenuSearchInput
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={gt`Search tags`}
          aria-label={gt`Search tags`}
        />
      ) : null}
      {visible.length === 0 ? (
        <MenuItem disabled>
          {props.tags.length === 0 ? gt`No tags yet` : gt`No matching tags`}
        </MenuItem>
      ) : null}
      {visible.map((entry) => (
        <MenuCheckboxItem
          key={scientSourceTagKey(entry.tag)}
          checked={selected.has(scientSourceTagKey(entry.tag))}
          onCheckedChange={() => props.organize.toggleTag(entry.tag)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{entry.tag}</span>
            <Count value={entry.count} />
          </span>
        </MenuCheckboxItem>
      ))}
    </>
  );
}

function TopicChoices(props: {
  readonly organize: SourcesOrganize;
  readonly topics: ReadonlyArray<{ readonly topic: string; readonly count: number }>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const { filter } = props.organize;
  const needle = query.trim().toLocaleLowerCase();
  const visible = props.topics
    .filter((entry) => !needle || entry.topic.toLocaleLowerCase().includes(needle))
    .slice(0, 50);
  const selected = filter.topic === undefined ? ALL : scientSourceTopicKey(filter.topic);
  return (
    <>
      {props.topics.length > 8 ? (
        <MenuSearchInput
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={gt`Search topics`}
          aria-label={gt`Search topics`}
        />
      ) : null}
      <MenuRadioGroup
        value={selected}
        onValueChange={(value) =>
          props.organize.setFilter({
            ...filter,
            topic: props.topics.find((entry) => scientSourceTopicKey(entry.topic) === value)?.topic,
          })
        }
      >
        <MenuRadioItem value={ALL}>
          <T>Any topic</T>
        </MenuRadioItem>
        {visible.length === 0 ? (
          <MenuItem disabled>
            <T>No matching topics</T>
          </MenuItem>
        ) : null}
        {visible.map((entry) => (
          <MenuRadioItem
            key={scientSourceTopicKey(entry.topic)}
            value={scientSourceTopicKey(entry.topic)}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{entry.topic}</span>
              <Count value={entry.count} />
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </>
  );
}

/** One menu for every way of narrowing the list: collection, tags, type, PDF and saved searches. */
export function SourcesFilterMenu(props: {
  readonly organize: SourcesOrganize;
  readonly records: ReadonlyArray<SourceSummary>;
  readonly query: string;
  readonly onRequestName: (request: SourcesNameRequest) => void;
  /** Present when reading-state filters are available. */
  readonly scopes?: ScientSourcesOverviewResult["scopes"];
}) {
  const m = useMessages();
  const gt = useGT();
  const { organize, scopes } = props;
  const { filter, organization } = organize;
  const tags = scientSourceTagCounts(props.records);
  const types = [...new Set(props.records.map((record) => record.type))];
  const categories = scientSourceCategoryCounts(props.records);
  const selectedTagCount = filter.tags?.length ?? 0;
  const tree = orderedCollections(organization.collections);
  const shownId = organize.collection?.collectionId;
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [unfoldedFor, setUnfoldedFor] = useState(shownId);
  // The tree opens down to a collection once, when it starts being shown.
  if (unfoldedFor !== shownId) {
    setUnfoldedFor(shownId);
    const above = tree.find((entry) => entry.collection.collectionId === shownId)?.aboveIds ?? [];
    setUnfolded(new Set([...unfolded, ...above]));
  }
  const fold = (collectionId: string, open: boolean) => {
    const next = new Set(unfolded);
    if (open) next.add(collectionId);
    else next.delete(collectionId);
    setUnfolded(next);
  };
  const canSave = organize.filterActive || props.query.trim().length > 0;
  const newCollection = () =>
    props.onRequestName({
      title: gt`New collection`,
      label: gt`Collection name`,
      initialName: "",
      action: "Create",
      onSubmit: async (name) => {
        const collection = await organize.createCollection(name);
        if (collection) organize.showCollection(collection.collectionId);
        return collection !== null;
      },
    });
  const saveSearch = () =>
    props.onRequestName({
      title: gt`Save search`,
      label: gt`Search name`,
      initialName: organize.savedSearch?.name ?? "",
      action: "Save",
      onSubmit: async (name) => (await organize.saveSearch(name)) !== null,
    });

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={gt`Filter sources`}
                />
              }
            />
          }
        >
          <ListFilterIcon />
        </TooltipTrigger>
        <TooltipPopup>
          <T>Filter sources</T>
        </TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuSub>
          <MenuSubTrigger>
            <FolderIcon aria-hidden className="size-3.5" />
            <span className="flex-1">
              <T context="noun, a collection of sources">Collection</T>
            </span>
            <SubmenuValue>{organize.collection?.name ?? gt`All sources`}</SubmenuValue>
          </MenuSubTrigger>
          {/* A long name would stretch the submenu over its parent menu; it truncates instead. */}
          <MenuSubPopup className="max-w-64">
            <MenuRadioGroup
              value={organize.collection?.collectionId ?? ALL}
              onValueChange={(value) =>
                organize.showCollection(value === ALL ? undefined : String(value))
              }
            >
              <MenuRadioItem value={ALL}>
                <span className="flex min-w-0 items-center gap-2">
                  <LayersIcon aria-hidden className="size-3.5" />
                  <T>All sources</T>
                  <Count value={props.records.length} />
                </span>
              </MenuRadioItem>
              {tree
                .filter((entry) => entry.aboveIds.every((id) => unfolded.has(id)))
                .map(({ collection, aboveIds, hasChildren }) => {
                  const open = unfolded.has(collection.collectionId);
                  return (
                    // On the item, which keyboard navigation focuses, so the full name shows there too.
                    <ScientTooltip key={collection.collectionId} content={collection.name}>
                      <MenuRadioItem
                        value={collection.collectionId}
                        aria-expanded={hasChildren ? open : undefined}
                        onKeyDown={(event) => {
                          // The reading-forward arrow unfolds and the backward one folds; a folded
                          // row leaves the backward arrow to the menu.
                          const key = readingArrowKey(event.key, event.currentTarget);
                          const unfolds = key === "ArrowRight";
                          if (!hasChildren || unfolds === open) return;
                          if (!unfolds && key !== "ArrowLeft") return;
                          event.preventDefault();
                          event.stopPropagation();
                          fold(collection.collectionId, unfolds);
                        }}
                      >
                        <span
                          className="flex min-w-0 items-center gap-1.5"
                          style={collectionIndent(aboveIds.length)}
                        >
                          <span
                            aria-hidden
                            className={hasChildren ? "flex shrink-0" : "invisible flex shrink-0"}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              fold(collection.collectionId, !open);
                            }}
                          >
                            <ChevronRightIcon
                              className={open ? "size-3.5 rotate-90" : "size-3.5"}
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate">{collection.name}</span>
                          <Count
                            value={
                              scientSourceCollectionMemberIds(organization, collection.collectionId)
                                .size
                            }
                          />
                        </span>
                      </MenuRadioItem>
                    </ScientTooltip>
                  );
                })}
            </MenuRadioGroup>
            <MenuSeparator />
            <MenuItem disabled={!organize.canChange} onClick={newCollection}>
              <T>New collection…</T>
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>
            <TagIcon aria-hidden className="size-3.5" />
            <span className="flex-1">
              <T context="noun">Tags</T>
            </span>
            <SubmenuValue>
              {selectedTagCount === 0
                ? gt({ context: "filter, no restriction" })`Any`
                : `${selectedTagCount} selected`}
            </SubmenuValue>
          </MenuSubTrigger>
          <MenuSubPopup>
            <TagChoices organize={organize} tags={tags} />
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>
            <ShapesIcon aria-hidden className="size-3.5" />
            <span className="flex-1">
              <T context="a source's type">Type</T>
            </span>
            <SubmenuValue>
              {filter.type
                ? m(SCIENT_SOURCE_TYPE_LABELS[filter.type])
                : gt({ context: "filter, no restriction" })`Any`}
            </SubmenuValue>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup
              value={filter.type ?? ALL}
              onValueChange={(value) => {
                const type = types.find((entry) => entry === value);
                organize.setFilter({ ...filter, type });
              }}
            >
              <MenuRadioItem value={ALL}>
                <T>Any type</T>
              </MenuRadioItem>
              {types.map((type) => (
                <MenuRadioItem key={type} value={type}>
                  {m(SCIENT_SOURCE_TYPE_LABELS[type])}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        {categories.studyDesigns.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>
              <FlaskConicalIcon aria-hidden className="size-3.5" />
              <span className="flex-1">
                <T>Study design</T>
              </span>
              <SubmenuValue>
                {filter.studyDesign
                  ? m(SCIENT_SOURCE_STUDY_DESIGN_LABELS[filter.studyDesign])
                  : gt({ context: "filter, no restriction" })`Any`}
              </SubmenuValue>
            </MenuSubTrigger>
            <MenuSubPopup>
              <MenuRadioGroup
                value={filter.studyDesign ?? ALL}
                onValueChange={(value) =>
                  organize.setFilter({
                    ...filter,
                    studyDesign: categories.studyDesigns.find(
                      (entry) => entry.studyDesign === value,
                    )?.studyDesign,
                  })
                }
              >
                <MenuRadioItem value={ALL}>
                  <T>Any design</T>
                </MenuRadioItem>
                {categories.studyDesigns.map((entry) => (
                  <MenuRadioItem key={entry.studyDesign} value={entry.studyDesign}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">
                        {m(SCIENT_SOURCE_STUDY_DESIGN_LABELS[entry.studyDesign])}
                      </span>
                      <Count value={entry.count} />
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        {categories.topics.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>
              <HashIcon aria-hidden className="size-3.5" />
              <span className="flex-1">
                <T>Topic</T>
              </span>
              <SubmenuValue>
                {filter.topic ?? gt({ context: "filter, no restriction" })`Any`}
              </SubmenuValue>
            </MenuSubTrigger>
            <MenuSubPopup>
              <TopicChoices organize={organize} topics={categories.topics} />
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuSub>
          <MenuSubTrigger>
            <FileTextIcon aria-hidden className="size-3.5" />
            <span className="flex-1">PDF</span>
            <SubmenuValue>
              {filter.hasPdf === undefined
                ? gt({ context: "filter, no restriction" })`Any`
                : filter.hasPdf
                  ? gt`With PDF`
                  : gt`Without PDF`}
            </SubmenuValue>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup
              value={filter.hasPdf === undefined ? ALL : filter.hasPdf ? "yes" : "no"}
              onValueChange={(value) =>
                organize.setFilter({
                  ...filter,
                  hasPdf: value === "yes" ? true : value === "no" ? false : undefined,
                })
              }
            >
              <MenuRadioItem value={ALL}>
                <T context="filter, no restriction">Any</T>
              </MenuRadioItem>
              <MenuRadioItem value="yes">
                <T>With PDF</T>
              </MenuRadioItem>
              <MenuRadioItem value="no">
                <T>Without PDF</T>
              </MenuRadioItem>
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        {scopes ? (
          <>
            <MenuSeparator />
            <MenuCheckboxItem
              checked={organize.reading.unread === true}
              onCheckedChange={(checked) =>
                organize.setReading({
                  ...organize.reading,
                  unread: checked ? true : undefined,
                })
              }
            >
              <span className="flex min-w-0 items-center gap-2">
                <span aria-hidden className="size-1.5 rounded-full bg-sky-500" />
                {m(LIBRARY_LABELS.unread)}
              </span>
            </MenuCheckboxItem>
            <MenuCheckboxItem
              checked={organize.reading.starred === true}
              onCheckedChange={(checked) =>
                organize.setReading({
                  ...organize.reading,
                  starred: checked ? true : undefined,
                })
              }
            >
              <span className="flex min-w-0 items-center gap-2">
                <StarIcon aria-hidden className="size-3.5" />
                {m(LIBRARY_LABELS.starred)}
              </span>
            </MenuCheckboxItem>
          </>
        ) : null}
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger>
            <SearchIcon aria-hidden className="size-3.5" />
            <span className="flex-1">
              <T>Saved searches</T>
            </span>
          </MenuSubTrigger>
          <MenuSubPopup>
            {organization.savedSearches.length === 0 ? (
              <MenuItem disabled>
                <T>No saved searches</T>
              </MenuItem>
            ) : (
              organization.savedSearches
                .toSorted((left, right) =>
                  left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
                )
                .map((search) => (
                  <MenuItem
                    key={search.searchId}
                    variant={
                      organize.savedSearch?.searchId === search.searchId ? "selected" : "default"
                    }
                    onClick={() => organize.applySavedSearch(search.searchId)}
                  >
                    <span className="min-w-0 truncate">{search.name}</span>
                  </MenuItem>
                ))
            )}
            <MenuSeparator />
            <MenuItem disabled={!canSave || !organize.canChange} onClick={saveSearch}>
              <T>Save this search…</T>
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        {organization.issue ? <MenuItem disabled>{organization.issue}</MenuItem> : null}
      </MenuPopup>
    </Menu>
  );
}
