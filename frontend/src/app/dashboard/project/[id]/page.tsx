/**
 * Single Project Page with Generation Form
 */

'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Plus,
  Trash2,
  Rocket,
  FileText,
  Link as LinkIcon,
  Tag,
  KeyRound,
  SlidersHorizontal,
  MessageSquare,
} from 'lucide-react';

import {
  Card,
  Button,
  Input,
  TextArea,
  Select,
  Modal,
  ModalFooter,
  Badge,
  ProgressBar,
} from '@/components/ui';
import { ModelSelector } from '@/components/ModelSelector';
import { projectsApi, generationsApi, apiKeysApi } from '@/lib/api';
import { Project, Generation, ArticleType, LinkDisplayType, LinkPosition, GenerationStatus } from '@/types';
import { formatRelativeTime, getStatusLabel, cn } from '@/lib/utils';

const generationSchema = z.object({
  name: z.string().optional(),
  mainKeyword: z.string().min(1, 'Main keyword is required'),
  articleType: z.string(),
  keywords: z.string().optional(),
  language: z.string(),
  region: z.string(),
  lsiKeywords: z.string().optional(),
  comment: z.string().optional(),
  minWords: z.number().min(500).max(5000),
  maxWords: z.number().min(700).max(8000),
  model: z.string(),
  linksAsList: z.boolean(),
  linksListPosition: z.string().optional(),
  internalLinks: z.array(z.object({
    anchor: z.string().optional(),
    url: z.string().url('Invalid URL'),
    isAnchorless: z.boolean(),
    displayType: z.string(),
    position: z.string(),
  })),
});

type GenerationFormData = z.infer<typeof generationSchema>;

const articleTypeOptions = [
  { value: 'informational', label: 'Informational' },
  { value: 'commercial', label: 'Commercial' },
  { value: 'transactional', label: 'Transactional' },
  { value: 'navigational', label: 'Navigational' },
  { value: 'review', label: 'Review' },
  { value: 'comparison', label: 'Comparison' },
  { value: 'howto', label: 'How-To Guide' },
  { value: 'listicle', label: 'Listicle' },
];

const linkDisplayOptions = [
  { value: 'inline', label: 'Inline (in text)' },
  { value: 'list_end', label: 'List at end' },
  { value: 'list_start', label: 'List at start' },
  { value: 'sidebar', label: 'Sidebar' },
];

const linkPositionOptions = [
  { value: 'intro', label: 'Introduction' },
  { value: 'body', label: 'Body' },
  { value: 'conclusion', label: 'Conclusion' },
  { value: 'any', label: 'Any position' },
];

const languageOptions = [
  { value: 'en', label: 'English' },
  { value: 'ru', label: 'Russian' },
  { value: 'de', label: 'German' },
  { value: 'fr', label: 'French' },
  { value: 'es', label: 'Spanish' },
  { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'nl', label: 'Dutch' },
  { value: 'pl', label: 'Polish' },
  { value: 'uk', label: 'Ukrainian' },
];

const regionOptions = [
  { value: 'us', label: 'United States' },
  { value: 'gb', label: 'United Kingdom' },
  { value: 'de', label: 'Germany' },
  { value: 'fr', label: 'France' },
  { value: 'ru', label: 'Russia' },
  { value: 'es', label: 'Spain' },
  { value: 'it', label: 'Italy' },
  { value: 'nl', label: 'Netherlands' },
  { value: 'pl', label: 'Poland' },
  { value: 'ua', label: 'Ukraine' },
];

/** Grouped section wrapper for the generation form */
const FormSection = ({
  icon, title, hint, action, children,
}: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) => (
  <section className="rounded-xl border border-gray-100/70 bg-white/50 p-4 dark:border-gray-700/40 dark:bg-gray-800/40">
    <div className="mb-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-500 dark:bg-gray-700/50 dark:text-gray-400">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-tight text-gray-900 dark:text-white">{title}</h3>
          {hint && <p className="text-xs leading-tight text-gray-400">{hint}</p>}
        </div>
      </div>
      {action}
    </div>
    {children}
  </section>
);

export default function ProjectPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params.id as string;

  const [project, setProject] = useState<(Project & { generations: Generation[] }) | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [deleteGenerationId, setDeleteGenerationId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const {
    register,
    control,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<GenerationFormData>({
    resolver: zodResolver(generationSchema),
    defaultValues: {
      name: '',
      articleType: 'informational',
      language: 'en',
      region: 'us',
      minWords: 1200,
      maxWords: 1800,
      model: 'openai/gpt-5.2',
      linksAsList: false,
      internalLinks: [],
    },
  });

  const { fields, append, remove } = useFieldArray({
    control,
    name: 'internalLinks',
  });

  const linksAsList = watch('linksAsList');

  const fetchProject = async () => {
    try {
      const response = await projectsApi.getOne(projectId);
      if (response.success) {
        setProject(response.data as Project & { generations: Generation[] });
      }
    } catch (error) {
      toast.error('Failed to load project');
      router.push('/dashboard/projects');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchProject();
    const interval = setInterval(fetchProject, 10000);
    return () => clearInterval(interval);
  }, [projectId]);

  const onSubmit = async (data: GenerationFormData) => {
    try {
      // Check API keys status before starting generation
      const keysResponse = await apiKeysApi.getMaskedKeys();
      if (keysResponse.success && keysResponse.data) {
        const keys = keysResponse.data as {
          openRouter: { isConfigured: boolean; isValid: boolean; lastChecked?: string | null };
          firecrawl: { isConfigured: boolean; isValid: boolean; lastChecked?: string | null };
        };

        // Check OpenRouter
        if (!keys.openRouter.isConfigured) {
          toast.error('OpenRouter API key is not configured. Please add it in Settings.');
          router.push('/dashboard/settings');
          return;
        }
        if (!keys.openRouter.lastChecked) {
          toast.error('OpenRouter API key has not been tested. Please test it in Settings.');
          router.push('/dashboard/settings');
          return;
        }
        if (!keys.openRouter.isValid) {
          toast.error('OpenRouter API key is not valid. Please update it in Settings.');
          router.push('/dashboard/settings');
          return;
        }

        // Check Firecrawl
        if (!keys.firecrawl.isConfigured) {
          toast.error('Firecrawl API key is not configured. Please add it in Settings.');
          router.push('/dashboard/settings');
          return;
        }
        if (!keys.firecrawl.lastChecked) {
          toast.error('Firecrawl API key has not been tested. Please test it in Settings.');
          router.push('/dashboard/settings');
          return;
        }
        if (!keys.firecrawl.isValid) {
          toast.error('Firecrawl API key is not valid. Please update it in Settings.');
          router.push('/dashboard/settings');
          return;
        }
      }

      const config = {
        name: data.name?.trim() || undefined,
        mainKeyword: data.mainKeyword,
        articleType: data.articleType,
        keywords: data.keywords?.split(',').map((k) => k.trim()).filter(Boolean) || [],
        language: data.language,
        region: data.region,
        lsiKeywords: data.lsiKeywords?.split(',').map((k) => k.trim()).filter(Boolean) || [],
        comment: data.comment,
        minWords: data.minWords,
        maxWords: data.maxWords,
        model: data.model,
        internalLinks: data.internalLinks,
        linksAsList: data.linksAsList,
        linksListPosition: data.linksListPosition,
      };

      const response = await generationsApi.create(projectId, config);

      if (response.success) {
        toast.success('Generation started!');
        setIsFormOpen(false);
        reset();
        fetchProject();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start generation';
      toast.error(message);
    }
  };

  /** Open the form, inheriting type/language/region/model from the project's latest generation */
  const openNewGeneration = () => {
    const latest = project?.generations?.length
      ? [...project.generations].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )[0]
      : null;

    reset({
      name: '',
      mainKeyword: '',
      keywords: '',
      lsiKeywords: '',
      comment: '',
      minWords: 1200,
      maxWords: 1800,
      linksAsList: false,
      linksListPosition: undefined,
      internalLinks: [],
      // Inherited from the last generation in this project
      articleType: latest?.config.articleType || 'informational',
      language: latest?.config.language || 'en',
      region: latest?.config.region || 'us',
      model: latest?.config.model || 'openai/gpt-5.2',
    });
    setIsFormOpen(true);
  };

  const addLink = () => {
    append({
      anchor: '',
      url: '',
      isAnchorless: false,
      displayType: 'inline',
      position: 'body',
    });
  };

  const handleDeleteGeneration = async () => {
    if (!deleteGenerationId) return;

    setIsDeleting(true);
    try {
      const response = await generationsApi.delete(deleteGenerationId);
      if (response.success) {
        toast.success('Generation deleted');
        setDeleteGenerationId(null);
        fetchProject();
      }
    } catch (error) {
      toast.error('Failed to delete generation');
    } finally {
      setIsDeleting(false);
    }
  };

  /** Status → left-stripe colour for generation rows */
  const statusStripeColor = (status: GenerationStatus) => {
    switch (status) {
      case GenerationStatus.COMPLETED: return 'bg-emerald-400';
      case GenerationStatus.FAILED: return 'bg-red-400';
      case GenerationStatus.QUEUED: return 'bg-gray-300 dark:bg-gray-600';
      default: return 'bg-blue-400';
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-full flex-col gap-3">
        <div className="h-7 w-64 rounded bg-gray-200 dark:bg-gray-700" />
        <div className="h-40 rounded-xl bg-gray-200 dark:bg-gray-700" />
      </div>
    );
  }

  if (!project) {
    return null;
  }

  return (
    <div className="noise-bg flex h-full flex-col gap-3">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/dashboard/projects">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <h1 className="header-underline text-2xl font-bold text-gray-900 dark:text-white">
              {project.name}
            </h1>
            {project.description && (
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                {project.description}
              </p>
            )}
          </div>
        </div>
        <Button
          size="sm"
          leftIcon={<Rocket className="h-4 w-4" />}
          onClick={openNewGeneration}
        >
          New Generation
        </Button>
      </div>

      {/* Generations List */}
      <Card className="card-shine flex min-h-0 flex-1 flex-col overflow-hidden !p-0">
        <div className="flex shrink-0 items-center gap-2 border-b border-gray-100/60 px-4 py-3 dark:border-gray-700/30">
          <FileText className="h-4 w-4 text-gray-500" />
          <span className="text-sm font-semibold text-gray-900 dark:text-white">
            Generations ({project.generations?.length || 0})
          </span>
        </div>

        {!project.generations?.length ? (
          <div className="flex flex-1 items-center justify-center py-12 text-center">
            <div>
              <Rocket className="mx-auto h-14 w-14 text-gray-300 dark:text-gray-600" />
              <h3 className="mt-3 text-base font-medium text-gray-900 dark:text-white">
                No generations yet
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Start your first article generation in this project
              </p>
              <Button
                size="sm"
                className="mt-4"
                leftIcon={<Rocket className="h-4 w-4" />}
                onClick={openNewGeneration}
              >
                Start First Generation
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            <div className="divide-y divide-gray-100/60 dark:divide-gray-700/30">
              {project.generations.map((gen) => {
                const isActive = gen.status !== GenerationStatus.COMPLETED
                  && gen.status !== GenerationStatus.FAILED
                  && gen.status !== GenerationStatus.QUEUED;

                return (
                  <div
                    key={gen._id}
                    className={cn(
                      'group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-gray-50/80 dark:hover:bg-gray-700/30',
                      isActive && 'active-glow'
                    )}
                  >
                    {/* Status stripe */}
                    <div className={cn('h-8 w-1 shrink-0 rounded-full', statusStripeColor(gen.status))} />

                    <Link
                      href={`/dashboard/generation/${gen._id}`}
                      className="flex-1 min-w-0"
                    >
                      <div className="flex items-center gap-2">
                        <h4 className="truncate text-sm font-medium text-gray-900 dark:text-white">
                          {gen.name || gen.config.mainKeyword}
                        </h4>
                        <Badge
                          variant={
                            gen.status === GenerationStatus.COMPLETED
                              ? 'success'
                              : gen.status === GenerationStatus.FAILED
                              ? 'error'
                              : gen.status === GenerationStatus.QUEUED
                              ? 'default'
                              : 'info'
                          }
                          size="sm"
                        >
                          {getStatusLabel(gen.status)}
                        </Badge>
                      </div>
                      <div className="mt-0.5 flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                        {gen.name && gen.name !== gen.config.mainKeyword && (
                          <span className="flex items-center gap-1 truncate text-gray-400">
                            <KeyRound className="h-3 w-3 shrink-0" />{gen.config.mainKeyword}
                          </span>
                        )}
                        <span className="capitalize">{gen.config.articleType}</span>
                        <span>{gen.config.language.toUpperCase()}</span>
                        <span>{formatRelativeTime(gen.createdAt)}</span>
                      </div>
                    </Link>

                    <div className="flex shrink-0 items-center gap-2">
                      {isActive && (
                        <div className="w-28">
                          <ProgressBar value={gen.progress} size="sm" />
                        </div>
                      )}
                      <button
                        onClick={() => setDeleteGenerationId(gen._id)}
                        className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Card>

      {/* Generation Form Modal */}
      <Modal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        title="New Article Generation"
        description="Configure your SEO article generation settings"
        size="3xl"
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 max-h-[72vh] overflow-y-auto px-0.5 pr-1">
          {/* ─── Basics ─── */}
          <FormSection icon={<FileText className="h-4 w-4" />} title="Basics">
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label="Generation Name"
                  placeholder="Leave empty for «без названия»"
                  helperText="Shown in lists — duplicates get auto-numbered"
                  {...register('name')}
                />
                <Input
                  label="Main Keyword *"
                  placeholder="e.g., best coffee makers 2024"
                  error={errors.mainKeyword?.message}
                  {...register('mainKeyword')}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select label="Article Type" options={articleTypeOptions} {...register('articleType')} />
                <Select label="Language" options={languageOptions} {...register('language')} />
                <Select label="Region" options={regionOptions} {...register('region')} />
              </div>
            </div>
          </FormSection>

          {/* ─── Keywords ─── */}
          <FormSection icon={<KeyRound className="h-4 w-4" />} title="Keywords" hint="Optional — comma-separated">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Additional Keywords"
                placeholder="keyword1, keyword2, keyword3"
                helperText="Extra keywords to include"
                {...register('keywords')}
              />
              <Input
                label="LSI Keywords"
                placeholder="related1, related2, related3"
                helperText="Semantic variations"
                {...register('lsiKeywords')}
              />
            </div>
          </FormSection>

          {/* ─── Length & Model ─── */}
          <FormSection icon={<SlidersHorizontal className="h-4 w-4" />} title="Length & Model">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Word Count Range
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    placeholder="1200"
                    error={errors.minWords?.message}
                    {...register('minWords', { valueAsNumber: true })}
                  />
                  <span className="shrink-0 text-gray-400">—</span>
                  <Input
                    type="number"
                    placeholder="1800"
                    error={errors.maxWords?.message}
                    {...register('maxWords', { valueAsNumber: true })}
                  />
                </div>
              </div>
              <ModelSelector
                label="AI Model"
                value={watch('model')}
                onChange={(modelId) => setValue('model', modelId)}
              />
            </div>
          </FormSection>

          {/* ─── Instructions ─── */}
          <FormSection icon={<MessageSquare className="h-4 w-4" />} title="Instructions" hint="Optional — tone, style, constraints">
            <TextArea
              placeholder="e.g., Use formal Sie-form, mention pricing, avoid superlatives…"
              rows={3}
              {...register('comment')}
            />
          </FormSection>

          {/* ─── Internal Links ─── */}
          <FormSection
            icon={<LinkIcon className="h-4 w-4" />}
            title="Internal Links"
            hint={fields.length > 0 ? `${fields.length} link${fields.length > 1 ? 's' : ''}` : 'Optional'}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={addLink}
              >
                Add Link
              </Button>
            }
          >
            {fields.length === 0 ? (
              <p className="rounded-lg border border-dashed border-gray-200 px-3 py-4 text-center text-sm text-gray-400 dark:border-gray-700">
                No internal links. Click “Add Link” to insert links into your article.
              </p>
            ) : (
              <div className="space-y-3">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="rounded border-gray-300" {...register('linksAsList')} />
                  <span className="text-sm text-gray-600 dark:text-gray-400">Display links as a list</span>
                  {linksAsList && (
                    <Select options={linkPositionOptions} className="ml-2 w-40" {...register('linksListPosition')} />
                  )}
                </label>

                {fields.map((field, index) => (
                  <div
                    key={field.id}
                    className="rounded-lg border border-gray-100/70 bg-white/60 p-3 dark:border-gray-700/40 dark:bg-gray-800/60"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">
                        <LinkIcon className="h-3.5 w-3.5" /> Link {index + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => remove(index)}
                        className="rounded-md p-1 text-gray-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <Input
                        placeholder="URL *"
                        error={errors.internalLinks?.[index]?.url?.message}
                        {...register(`internalLinks.${index}.url`)}
                      />
                      <Input
                        placeholder="Anchor text (optional)"
                        {...register(`internalLinks.${index}.anchor`)}
                      />
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="rounded border-gray-300"
                          {...register(`internalLinks.${index}.isAnchorless`)}
                        />
                        <span className="text-sm text-gray-600 dark:text-gray-400">No anchor (bare URL)</span>
                      </label>
                      <Select
                        options={linkDisplayOptions}
                        className="w-40"
                        {...register(`internalLinks.${index}.displayType`)}
                      />
                      <Select
                        options={linkPositionOptions}
                        className="w-40"
                        {...register(`internalLinks.${index}.position`)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </FormSection>

          <ModalFooter className="sticky bottom-0 -mx-0.5 bg-white px-0.5 pt-3 dark:bg-gray-800">
            <Button type="button" variant="secondary" onClick={() => setIsFormOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={isSubmitting} leftIcon={<Rocket className="h-4 w-4" />}>
              Start Generation
            </Button>
          </ModalFooter>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!deleteGenerationId}
        onClose={() => setDeleteGenerationId(null)}
        title="Delete Generation"
        description="Are you sure you want to delete this generation? This action cannot be undone."
        size="sm"
      >
        <ModalFooter>
          <Button
            variant="secondary"
            onClick={() => setDeleteGenerationId(null)}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            isLoading={isDeleting}
            leftIcon={<Trash2 className="h-4 w-4" />}
            onClick={handleDeleteGeneration}
          >
            Delete
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
