import { Profiler } from 'react'
import { describe, expect, it, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, type UseFormSetValue } from 'react-hook-form'
import {
  clientFieldsToZod,
  type ClientArrayField,
  type ClientBlocksField,
  type ClientCheckboxField,
  type ClientCodeField,
  type ClientDateField,
  type ClientEmailField,
  type ClientGroupField,
  type ClientJsonField,
  type ClientNumberField,
  type ClientPointField,
  type ClientRadioField,
  type ClientRelationshipField,
  type ClientRichTextField,
  type ClientSelectField,
  type ClientSlugField,
  type ClientTextareaField,
  type ClientTextField,
  type ClientUploadField,
  type FieldPermission,
} from '@lontar/core/client'
import { computeDefaultValues } from '../utils/form-utils'
import { PortalContainerProvider } from '../context/PortalContainer'
import { chooseSelectOption } from '../test/radix'
import { FieldRenderer, slugify } from './FieldRenderer'

describe('slugify', () => {
  it('converts titles to URL-safe slugs', () => {
    expect(slugify('Hello World')).toBe('hello-world')
    expect(slugify('  My First Post!  ')).toBe('my-first-post')
    expect(slugify('TypeScript 5.0 is Great & Fast')).toBe('typescript-50-is-great-fast')
    expect(slugify('multiple---hyphens___and spaces')).toBe('multiple-hyphens-and-spaces')
    expect(slugify('')).toBe('')
  })
})

function FormWrapper({
  children,
  defaultValues = {},
}: {
  children: (methods: ReturnType<typeof useForm<Record<string, unknown>>>) => React.ReactNode
  defaultValues?: Record<string, unknown>
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const methods = useForm<Record<string, unknown>>({ defaultValues })
  return (
    <QueryClientProvider client={queryClient}>
      <PortalContainerProvider>
        <form>{children(methods)}</form>
      </PortalContainerProvider>
    </QueryClientProvider>
  )
}

describe('FieldRenderer', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders textarea with custom rows, minLength, and maxLength', () => {
    const field: ClientTextareaField = {
      name: 'content',
      type: 'textarea',
      label: 'Content',
      required: true,
      rows: 8,
      minLength: 10,
      maxLength: 500,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea.getAttribute('rows')).toBe('8')
    expect(textarea.getAttribute('minlength')).toBe('10')
    expect(textarea.getAttribute('maxlength')).toBe('500')
    expect(screen.getByText('Content')).toBeTruthy()
    expect(screen.getByText('*')).toBeTruthy()
  })

  it('renders code field with language and editor (ADR 0031)', () => {
    const field: ClientCodeField = {
      name: 'codeSnippet',
      type: 'code',
      label: 'Code Snippet',
      language: 'typescript',
      required: true,
      minLength: 5,
      maxLength: 1000,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea.getAttribute('minlength')).toBe('5')
    expect(textarea.getAttribute('maxlength')).toBe('1000')
    expect(screen.getByText('Code Snippet')).toBeTruthy()
    expect(screen.getByText('typescript')).toBeTruthy()
    expect(screen.getByText('*')).toBeTruthy()
  })

  it('renders json field with json editor and handles inline errors for invalid JSON (ADR 0031)', () => {
    const field: ClientJsonField = {
      name: 'metadata',
      type: 'json',
      label: 'Metadata',
      required: true,
      maxBytes: 1024,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(screen.getByText('Metadata')).toBeTruthy()
    expect(screen.getByText('json')).toBeTruthy()
    expect(screen.getByText('*')).toBeTruthy()

    // Test entering invalid JSON displays inline error
    fireEvent.change(textarea, { target: { value: '{ invalid: ' } })
    expect(screen.getByRole('alert')).toBeTruthy()

    // Test entering valid JSON clears error
    fireEvent.change(textarea, { target: { value: '{"valid": true}' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('blocks a submit while a json field holds text that does not parse (#548)', async () => {
    const field: ClientJsonField = {
      name: 'metadata',
      type: 'json',
      label: 'Metadata',
      required: false,
    }
    const onValid = vi.fn()
    const onInvalid = vi.fn()

    function JsonForm() {
      const methods = useForm<Record<string, unknown>>({
        defaultValues: { metadata: 'plain text' },
        resolver: zodResolver(clientFieldsToZod([field])),
      })
      return (
        <form onSubmit={(e) => void methods.handleSubmit(onValid, onInvalid)(e)}>
          <FieldRenderer field={field} control={methods.control} register={methods.register} />
          <button type="submit">Save</button>
          <button type="button" onClick={() => methods.reset({ metadata: { a: 1 } })}>
            Reset
          </button>
        </form>
      )
    }
    render(<JsonForm />)

    // A stored string is shown as JSON, so it can be edited and saved again.
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(textarea.value).toBe('"plain text"')

    fireEvent.change(textarea, { target: { value: '{not json' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onInvalid).toHaveBeenCalledTimes(1))
    expect(onInvalid.mock.calls[0]?.[0]).toHaveProperty('metadata')
    expect(onValid).not.toHaveBeenCalled()
    expect(textarea.value).toBe('{not json')

    fireEvent.change(textarea, { target: { value: '{"ok":  true}' } })
    expect(textarea.value).toBe('{"ok":  true}')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onValid).toHaveBeenCalledTimes(1))
    expect(onValid.mock.calls[0]?.[0]).toEqual({ metadata: { ok: true } })

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(textarea.value).toBe('{\n  "a": 1\n}'))
  })

  it('renders email input with type="email"', () => {
    const field: ClientEmailField = {
      name: 'email',
      type: 'email',
      label: 'Email Address',
      required: false,
      maxLength: 255,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Email Address' })
    expect(input.type).toBe('email')
    expect(input.getAttribute('maxlength')).toBe('255')
    expect(screen.getByText('Email Address')).toBeTruthy()
  })

  it('renders slug input with sync button and auto-syncs in create mode', async () => {
    const titleField: ClientTextField = {
      name: 'title',
      type: 'text',
      label: 'Title',
      required: true,
    }

    const slugField: ClientSlugField = {
      name: 'slug',
      type: 'slug',
      label: 'Slug',
      required: true,
      from: 'title',
    }

    render(
      <FormWrapper defaultValues={{ title: '', slug: '' }}>
        {({ control, register, setValue, watch }) => (
          <>
            <FieldRenderer field={titleField} control={control} register={register} />
            <FieldRenderer
              field={slugField}
              control={control}
              register={register}
              setValue={setValue}
              watch={watch}
              mode="create"
            />
          </>
        )}
      </FormWrapper>,
    )

    const titleInput = screen.getByRole<HTMLInputElement>('textbox', { name: /^title/i })
    const slugInput = screen.getByRole<HTMLInputElement>('textbox', { name: /^slug/i })
    const syncBtn = screen.getByRole('button', { name: /sync/i })

    fireEvent.change(titleInput, { target: { value: 'My Awesome Post' } })

    await waitFor(() => {
      expect(slugInput.value).toBe('my-awesome-post')
    })

    // Manual typing stops auto-sync
    fireEvent.change(slugInput, { target: { value: 'custom-slug' } })
    fireEvent.change(titleInput, { target: { value: 'Another Title' } })

    expect(slugInput.value).toBe('custom-slug')

    // Clicking sync re-syncs
    fireEvent.click(syncBtn)
    await waitFor(() => {
      expect(slugInput.value).toBe('another-title')
    })
  })

  it('does not auto-sync in edit mode', async () => {
    const titleField: ClientTextField = {
      name: 'title',
      type: 'text',
      label: 'Title',
      required: true,
    }

    const slugField: ClientSlugField = {
      name: 'slug',
      type: 'slug',
      label: 'Slug',
      required: true,
      from: 'title',
    }

    render(
      <FormWrapper defaultValues={{ title: 'Existing Title', slug: 'existing-title' }}>
        {({ control, register, setValue, watch }) => (
          <>
            <FieldRenderer field={titleField} control={control} register={register} />
            <FieldRenderer
              field={slugField}
              control={control}
              register={register}
              setValue={setValue}
              watch={watch}
              mode="edit"
            />
          </>
        )}
      </FormWrapper>,
    )

    const titleInput = screen.getByRole<HTMLInputElement>('textbox', { name: /^title/i })
    const slugInput = screen.getByRole<HTMLInputElement>('textbox', { name: /^slug/i })

    fireEvent.change(titleInput, { target: { value: 'Completely Changed Title' } })

    // Slug should not have changed automatically in edit mode
    expect(slugInput.value).toBe('existing-title')

    // But clicking Sync button should sync it
    const syncBtn = screen.getByRole('button', { name: /sync/i })
    fireEvent.click(syncBtn)

    await waitFor(() => {
      expect(slugInput.value).toBe('completely-changed-title')
    })
  })

  it('displays validation error message when error is provided', () => {
    const field: ClientTextField = {
      name: 'title',
      type: 'text',
      label: 'Title',
      required: true,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={field}
            control={control}
            register={register}
            error={{ message: 'Title is required' }}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Title is required')).toBeTruthy()
  })

  it('renders checkbox input with label and handles toggle', () => {
    const field: ClientCheckboxField = {
      name: 'isPublished',
      type: 'checkbox',
      label: 'Published',
      required: false,
    }

    render(
      <FormWrapper defaultValues={{ isPublished: false }}>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const checkbox = screen.getByRole('checkbox', { name: 'Published' })
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Published')).toBeTruthy()

    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')

    // The label toggles it too, as it did for the native checkbox.
    fireEvent.click(screen.getByText('Published'))
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
  })

  it('renders select dropdown with options and handles selection', () => {
    const field: ClientSelectField = {
      name: 'status',
      type: 'select',
      label: 'Status',
      required: true,
      options: [
        { label: 'Draft', value: 'draft' },
        { label: 'Published', value: 'published' },
      ],
    }

    render(
      <FormWrapper defaultValues={{ status: 'draft' }}>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const trigger = screen.getByRole('combobox', { name: /^status/i })
    expect(trigger.textContent).toBe('Draft')
    expect(trigger.getAttribute('aria-required')).toBe('true')

    chooseSelectOption(trigger, 'Published')
    expect(trigger.textContent).toBe('Published')
  })

  it('renders radio field with options and handles selection (ADR 0031)', () => {
    const field: ClientRadioField = {
      name: 'theme',
      type: 'radio',
      label: 'Theme',
      required: true,
      layout: 'vertical',
      options: [
        { label: 'Light Mode', value: 'light' },
        { label: 'Dark Mode', value: 'dark' },
      ],
    }

    render(
      <FormWrapper defaultValues={{ theme: 'light' }}>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const radioGroup = screen.getByRole('radiogroup', { name: /^theme/i })
    expect(radioGroup).toBeDefined()
    expect(radioGroup.className).toContain('lt:grid')

    const lightOption = screen.getByRole('radio', { name: 'Light Mode' })
    const darkOption = screen.getByRole('radio', { name: 'Dark Mode' })

    expect(lightOption.getAttribute('aria-checked')).toBe('true')
    expect(darkOption.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(darkOption)
    expect(lightOption.getAttribute('aria-checked')).toBe('false')
    expect(darkOption.getAttribute('aria-checked')).toBe('true')
  })

  it('renders radio field with horizontal layout (ADR 0031)', () => {
    const field: ClientRadioField = {
      name: 'alignment',
      type: 'radio',
      label: 'Alignment',
      required: false,
      layout: 'horizontal',
      options: [
        { label: 'Left', value: 'left' },
        { label: 'Center', value: 'center' },
        { label: 'Right', value: 'right' },
      ],
    }

    render(
      <FormWrapper defaultValues={{ alignment: 'left' }}>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const radioGroup = screen.getByRole('radiogroup', { name: /^alignment/i })
    expect(radioGroup.className).toContain('lt:flex')
    expect(radioGroup.className).toContain('lt:gap-4')
  })

  it('lists every option, and an empty choice only when the select is optional', () => {
    const options = [
      { label: 'Draft', value: 'draft' },
      { label: 'Published', value: 'published' },
    ]

    const { unmount } = render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={{ name: 'status', type: 'select', label: 'Status', required: true, options }}
            control={control}
            register={register}
          />
        )}
      </FormWrapper>,
    )
    fireEvent.keyDown(screen.getByRole('combobox', { name: /^status/i }), { key: 'ArrowDown' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Draft', 'Published'])
    unmount()

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={{ name: 'status', type: 'select', label: 'Status', required: false, options }}
            control={control}
            register={register}
          />
        )}
      </FormWrapper>,
    )
    fireEvent.keyDown(screen.getByRole('combobox', { name: /^status/i }), { key: 'ArrowDown' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      '-- Select --',
      'Draft',
      'Published',
    ])
  })

  it('renders the date as a labelled picker showing the stored local time', () => {
    const field: ClientDateField = {
      name: 'publishedAt',
      type: 'date',
      label: 'Publish Date',
      required: true,
    }

    render(
      <FormWrapper defaultValues={{ publishedAt: '2026-11-01T10:00' }}>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const trigger = screen.getByLabelText(/^publish date/i)
    expect(trigger.getAttribute('aria-required')).toBe('true')
    expect(trigger.textContent).toBe(
      new Date(2026, 10, 1, 10, 0).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    )

    fireEvent.click(trigger)
    expect(
      screen.getByRole('button', { name: /November 1(st)?, 2026/ }).closest('[data-selected]'),
    ).not.toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Time').value).toBe('10:00')
    // Required, so there is nothing to clear to.
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('offers Clear on an optional date, and shows a placeholder when empty', () => {
    const field: ClientDateField = {
      name: 'publishedAt',
      type: 'date',
      label: 'Publish Date',
      required: false,
    }

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={field} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const trigger = screen.getByLabelText(/^publish date/i)
    expect(trigger.textContent).toBe('Pick a date')

    fireEvent.click(trigger)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>('Time').disabled).toBe(true)
  })

  it('renders richText editor with toolbar buttons and content area', () => {
    const field: ClientRichTextField = {
      name: 'body',
      type: 'richText',
      label: 'Article Body',
      required: true,
    }

    render(
      <FormWrapper
        defaultValues={{
          body: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello Tiptap' }] }],
          },
        }}
      >
        {({ control, register, setValue, watch }) => (
          <FieldRenderer
            field={field}
            control={control}
            register={register}
            setValue={setValue}
            watch={watch}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Article Body')).toBeTruthy()
    expect(screen.getByTestId('richtext-body')).toBeTruthy()
    expect(screen.getByTestId('richtext-bold')).toBeTruthy()
    expect(screen.getByTestId('richtext-italic')).toBeTruthy()
    expect(screen.getByTestId('richtext-h1')).toBeTruthy()
    expect(screen.getByTestId('richtext-bulletList')).toBeTruthy()
    expect(screen.getByTestId('richtext-link')).toBeTruthy()
  })

  it('renders single relationship picker', () => {
    const field: ClientRelationshipField = {
      name: 'author',
      type: 'relationship',
      relationTo: 'users',
      label: 'Author',
      required: true,
    }

    render(
      <FormWrapper defaultValues={{ author: 42 }}>
        {({ control, register, setValue, watch }) => (
          <FieldRenderer
            field={field}
            control={control}
            register={register}
            setValue={setValue}
            watch={watch}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Author')).toBeTruthy()
    expect(screen.getByTestId('relationship-single-selected')).toBeTruthy()
  })

  it('renders hasMany relationship picker', () => {
    const field: ClientRelationshipField = {
      name: 'categories',
      type: 'relationship',
      relationTo: 'categories',
      hasMany: true,
      label: 'Categories',
      required: false,
    }

    render(
      <FormWrapper defaultValues={{ categories: [1, 2, 3] }}>
        {({ control, register, setValue, watch }) => (
          <FieldRenderer
            field={field}
            control={control}
            register={register}
            setValue={setValue}
            watch={watch}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Categories')).toBeTruthy()
    expect(screen.getByTestId('relationship-many-list')).toBeTruthy()
    expect(screen.getByTestId('relationship-item-1')).toBeTruthy()
    expect(screen.getByTestId('relationship-item-2')).toBeTruthy()
    expect(screen.getByTestId('relationship-item-3')).toBeTruthy()
  })

  it('renders upload picker', () => {
    const field: ClientUploadField = {
      name: 'cover',
      type: 'upload',
      relationTo: 'media',
      label: 'Cover Image',
      required: true,
    }

    render(
      <FormWrapper>
        {({ control, register, setValue, watch }) => (
          <FieldRenderer
            field={field}
            control={control}
            register={register}
            setValue={setValue}
            watch={watch}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Cover Image')).toBeTruthy()
    expect(screen.getByTestId('upload-picker-browse-btn')).toBeTruthy()
  })

  it('renders point field with longitude and latitude inputs (ADR 0031)', () => {
    const field: ClientPointField = {
      name: 'location',
      type: 'point',
      label: 'Location',
      required: true,
    }

    render(
      <FormWrapper defaultValues={{ location: [106.8456, -6.2088] }}>
        {({ control, register, setValue }) => (
          <FieldRenderer field={field} control={control} register={register} setValue={setValue} />
        )}
      </FormWrapper>,
    )

    const lngInput = screen.getByTestId<HTMLInputElement>('point-input-location-lng')
    const latInput = screen.getByTestId<HTMLInputElement>('point-input-location-lat')

    expect(screen.getByText('Location')).toBeTruthy()
    expect(screen.getByText('Longitude')).toBeTruthy()
    expect(screen.getByText('Latitude')).toBeTruthy()
    expect(lngInput.value).toBe('106.8456')
    expect(latInput.value).toBe('-6.2088')

    fireEvent.change(lngInput, { target: { value: '107.5' } })
    expect(lngInput.value).toBe('107.5')
  })

  it('renders hasMany text field with tag badges, add input and remove button', () => {
    const field: ClientTextField = {
      name: 'tags',
      type: 'text',
      label: 'Tags',
      hasMany: true,
      required: false,
    }

    render(
      <FormWrapper defaultValues={{ tags: ['react', 'node'] }}>
        {({ control, register, setValue }) => (
          <FieldRenderer field={field} control={control} register={register} setValue={setValue} />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('react')).toBeTruthy()
    expect(screen.getByText('node')).toBeTruthy()

    const input = screen.getByPlaceholderText('Add Tags...')
    const addButton = screen.getByRole('button', { name: /^add$/i })

    fireEvent.change(input, { target: { value: 'vue' } })
    fireEvent.click(addButton)

    expect(screen.getByText('vue')).toBeTruthy()

    const removeReactBtn = screen.getByRole('button', { name: 'Remove react' })
    fireEvent.click(removeReactBtn)
    expect(screen.queryByText('react')).toBeNull()
  })

  it('renders hasMany number field with rows and add button', () => {
    const field: ClientNumberField = {
      name: 'scores',
      type: 'number',
      label: 'Scores',
      hasMany: true,
      integer: true,
      required: false,
    }

    render(
      <FormWrapper defaultValues={{ scores: [10, 20] }}>
        {({ control, register, setValue }) => (
          <FieldRenderer field={field} control={control} register={register} setValue={setValue} />
        )}
      </FormWrapper>,
    )

    const inputs = screen.getAllByRole<HTMLInputElement>('spinbutton')
    expect(inputs).toHaveLength(2)
    expect(inputs[0]?.value).toBe('10')
    expect(inputs[1]?.value).toBe('20')

    const addBtn = screen.getByRole('button', { name: /add scores/i })
    fireEvent.click(addBtn)

    const updatedInputs = screen.getAllByRole<HTMLInputElement>('spinbutton')
    expect(updatedInputs).toHaveLength(3)

    const removeBtn = screen.getByRole('button', { name: 'Remove row 1' })
    fireEvent.click(removeBtn)

    const finalInputs = screen.getAllByRole<HTMLInputElement>('spinbutton')
    expect(finalInputs).toHaveLength(2)
  })
})

describe('FieldRenderer accessibility and binding', () => {
  afterEach(() => {
    cleanup()
  })

  const titleField: ClientTextField = {
    name: 'title',
    type: 'text',
    label: 'Title',
    required: true,
  }

  it('associates the error message with its control', () => {
    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={titleField}
            control={control}
            register={register}
            error={{ message: 'Title is required' }}
          />
        )}
      </FormWrapper>,
    )

    const input = screen.getByRole('textbox')
    const error = screen.getByRole('alert')

    expect(error.textContent).toBe('Title is required')
    expect(error.id).toBe('title-error')
    expect(input.getAttribute('aria-describedby')).toBe('title-error')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-required')).toBe('true')
  })

  it('leaves a control without an error unmarked', () => {
    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={titleField} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const input = screen.getByRole('textbox')
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(input.getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the id and name the test and e2e suites select by', () => {
    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={titleField} control={control} register={register} />
        )}
      </FormWrapper>,
    )

    const input = screen.getByRole('textbox')
    expect(input.getAttribute('name')).toBe('title')
    expect(input.id).toBe('title')
  })

  it('submits a cleared number field as null rather than an empty string', async () => {
    const viewsField: ClientNumberField = {
      name: 'views',
      type: 'number',
      label: 'Views',
      required: false,
    }
    let submitted: Record<string, unknown> | undefined

    render(
      <FormWrapper>
        {({ control, register, handleSubmit }) => (
          <>
            <FieldRenderer field={viewsField} control={control} register={register} />
            <button
              type="button"
              onClick={() => {
                void handleSubmit((values) => {
                  submitted = values
                })()
              }}
            >
              submit
            </button>
          </>
        )}
      </FormWrapper>,
    )

    const input = screen.getByRole('spinbutton')

    fireEvent.change(input, { target: { value: '42' } })
    fireEvent.click(screen.getByText('submit'))
    await waitFor(() => {
      expect(submitted?.views).toBe(42)
    })

    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByText('submit'))
    await waitFor(() => {
      expect(submitted?.views).toBeNull()
    })
  })

  it('does not warn about an input switching from uncontrolled to controlled', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer field={titleField} control={control} register={register} />
        )}
      </FormWrapper>,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } })

    const logged = consoleError.mock.calls.flat().join(' ')
    expect(logged).not.toContain('uncontrolled')
    consoleError.mockRestore()
  })
})

// What a select field submits, pinned independently of how it is rendered. The
// field started as a native <select> bound with `register`, where
// react-hook-form reads the DOM's current value as the initial one: an untouched
// required select submits its first option and an untouched optional one
// submits ''. A Radix Select has no DOM value to read, so a naive swap would
// submit undefined for both. These ran green against the native select before
// it was replaced, and must stay green after.
describe('select field payload', () => {
  afterEach(() => {
    cleanup()
  })

  const options = [
    { label: 'Draft', value: 'draft' },
    { label: 'Published', value: 'published' },
  ]

  function renderSelect(field: ClientSelectField, defaultValues: Record<string, unknown> = {}) {
    const result: { submitted?: Record<string, unknown> } = {}
    render(
      <FormWrapper defaultValues={defaultValues}>
        {({ control, register, handleSubmit }) => (
          <>
            <FieldRenderer field={field} control={control} register={register} />
            <button
              type="button"
              onClick={() => {
                void handleSubmit((values) => {
                  result.submitted = values
                })()
              }}
            >
              submit
            </button>
          </>
        )}
      </FormWrapper>,
    )
    return result
  }

  // Works against either rendering: a native <select> takes a change event, a
  // Radix trigger takes the pointer sequence in chooseSelectOption.
  function pick(label: string) {
    const control = screen.getByRole('combobox', { name: /^status/i })
    if (control instanceof HTMLSelectElement) {
      const option = Array.from(control.options).find((o) => o.text === label)
      fireEvent.change(control, { target: { value: option?.value } })
    } else {
      chooseSelectOption(control, label)
    }
  }

  async function submit(result: { submitted?: Record<string, unknown> }) {
    result.submitted = undefined
    fireEvent.click(screen.getByText('submit'))
    return waitFor(() => {
      const { submitted } = result
      if (!submitted) throw new Error('form has not submitted yet')
      return submitted
    })
  }

  it('submits the first option for an untouched required select with no default', async () => {
    const result = renderSelect({
      name: 'status',
      type: 'select',
      label: 'Status',
      required: true,
      options,
    })
    expect((await submit(result)).status).toBe('draft')
  })

  // The one case that could not be run against the native <select> first.
  // happy-dom leaves HTMLSelectElement.size and option.defaultSelected
  // undefined (a browser has 0 and false), so react-hook-form's isSelectEdited
  // concludes the select was edited and reads the DOM's first option instead of
  // the default. In a browser the default wins, which is what this asserts.
  it('submits the default for an untouched select that has one', async () => {
    const result = renderSelect(
      { name: 'status', type: 'select', label: 'Status', required: true, options },
      { status: 'published' },
    )
    expect((await submit(result)).status).toBe('published')
  })

  it('submits an empty string for an untouched optional select', async () => {
    const result = renderSelect({
      name: 'status',
      type: 'select',
      label: 'Status',
      required: false,
      options,
    })
    expect((await submit(result)).status).toBe('')
  })

  it('submits the chosen option, and an empty string once cleared', async () => {
    const result = renderSelect({
      name: 'status',
      type: 'select',
      label: 'Status',
      required: false,
      options,
    })

    pick('Published')
    expect((await submit(result)).status).toBe('published')

    pick('-- Select --')
    expect((await submit(result)).status).toBe('')
  })
})

describe('group field rendering and binding', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders a fieldset with legend and child fields', () => {
    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={{
              name: 'seo',
              type: 'group',
              label: 'SEO Settings',
              required: true,
              fields: [
                { name: 'metaTitle', type: 'text', label: 'Meta Title', required: true },
                {
                  name: 'metaDescription',
                  type: 'textarea',
                  label: 'Meta Description',
                  required: false,
                },
              ],
            }}
            control={control}
            register={register}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('SEO Settings')).toBeTruthy()
    expect(screen.getByLabelText(/Meta Title/)).toBeTruthy()
    expect(screen.getByLabelText(/Meta Description/)).toBeTruthy()
  })

  it('submits nested object with dot-notated registered inputs', async () => {
    let submittedData: Record<string, unknown> | undefined

    render(
      <FormWrapper
        defaultValues={{ seo: { metaTitle: 'Initial Title', metaDescription: 'Initial Desc' } }}
      >
        {({ control, register, handleSubmit }) => (
          <>
            <FieldRenderer
              field={{
                name: 'seo',
                type: 'group',
                label: 'SEO',
                required: false,
                fields: [
                  { name: 'metaTitle', type: 'text', label: 'Meta Title', required: true },
                  {
                    name: 'metaDescription',
                    type: 'textarea',
                    label: 'Meta Description',
                    required: false,
                  },
                ],
              }}
              control={control}
              register={register}
            />
            <button
              type="button"
              onClick={() => {
                void handleSubmit((data) => {
                  submittedData = data
                })()
              }}
            >
              Save
            </button>
          </>
        )}
      </FormWrapper>,
    )

    const titleInput = screen.getByLabelText(/Meta Title/)
    fireEvent.change(titleInput, { target: { value: 'Updated Title' } })

    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => {
      expect(submittedData).toEqual({
        seo: {
          metaTitle: 'Updated Title',
          metaDescription: 'Initial Desc',
        },
      })
    })
  })

  it('displays nested validation error on subfield', () => {
    render(
      <FormWrapper>
        {({ control, register }) => (
          <FieldRenderer
            field={{
              name: 'seo',
              type: 'group',
              label: 'SEO',
              required: false,
              fields: [{ name: 'metaTitle', type: 'text', label: 'Meta Title', required: true }],
            }}
            control={control}
            register={register}
            error={{
              metaTitle: { message: 'Meta title is required' },
            }}
          />
        )}
      </FormWrapper>,
    )

    expect(screen.getByText('Meta title is required')).toBeTruthy()
  })

  describe('array field', () => {
    const arrayField: ClientArrayField = {
      name: 'gallery',
      type: 'array',
      label: 'Photo Gallery',
      required: false,
      labels: { singular: 'Photo', plural: 'Photos' },
      admin: { description: 'Upload photos with captions', rowLabel: 'caption' },
      fields: [
        { name: 'caption', type: 'text', label: 'Caption', required: true },
        { name: 'author', type: 'text', label: 'Author', required: false },
      ],
    }

    it('renders empty array with Add button and appends a row when clicked', async () => {
      render(
        <FormWrapper defaultValues={{ gallery: [] }}>
          {({ control, register, watch }) => (
            <FieldRenderer field={arrayField} control={control} register={register} watch={watch} />
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Photo Gallery')).toBeTruthy()
      expect(screen.getByText('Upload photos with captions')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Add Photo' })).toBeTruthy()

      // Click Add Photo
      fireEvent.click(screen.getByRole('button', { name: 'Add Photo' }))

      // A new row is added with label Caption
      await waitFor(() => {
        expect(screen.getByLabelText(/Caption/)).toBeTruthy()
      })
    })

    it('supports add, move up/down, duplicate, and remove operations', async () => {
      let submittedData: unknown = null

      render(
        <FormWrapper
          defaultValues={{
            gallery: [
              { id: '1', caption: 'Pic A', author: 'Alice' },
              { id: '2', caption: 'Pic B', author: 'Bob' },
            ],
          }}
        >
          {({ control, register, watch, handleSubmit }) => (
            <>
              <FieldRenderer
                field={arrayField}
                control={control}
                register={register}
                watch={watch}
              />
              <button
                type="button"
                onClick={() => {
                  void handleSubmit((data) => {
                    submittedData = data
                  })()
                }}
              >
                Save
              </button>
            </>
          )}
        </FormWrapper>,
      )

      // Both rows should show their captions in the row headers
      expect(screen.getByText('Pic A')).toBeTruthy()
      expect(screen.getByText('Pic B')).toBeTruthy()

      // Reorder: Move second row up
      const moveUpButtons = screen.getAllByRole('button', { name: 'Move row up' })
      expect((moveUpButtons[0] as HTMLButtonElement).disabled).toBe(true)
      expect((moveUpButtons[1] as HTMLButtonElement).disabled).toBe(false)

      fireEvent.click(moveUpButtons[1]!)

      // Save and verify order swapped
      fireEvent.click(screen.getByText('Save'))
      await waitFor(() => {
        expect(submittedData).toMatchObject({
          gallery: [
            { caption: 'Pic B', author: 'Bob' },
            { caption: 'Pic A', author: 'Alice' },
          ],
        })
      })

      // Duplicate the first row (now Pic B)
      const duplicateButtons = screen.getAllByRole('button', { name: 'Duplicate row' })
      fireEvent.click(duplicateButtons[0]!)

      // There should now be 3 rows
      await waitFor(() => {
        const removeButtons = screen.getAllByRole('button', { name: 'Remove row' })
        expect(removeButtons).toHaveLength(3)
      })

      // Remove the last row
      const removeButtons = screen.getAllByRole('button', { name: 'Remove row' })
      fireEvent.click(removeButtons[2]!)

      await waitFor(() => {
        const currentRemoveButtons = screen.getAllByRole('button', { name: 'Remove row' })
        expect(currentRemoveButtons).toHaveLength(2)
      })
    })

    it('toggles collapse on row header click', () => {
      render(
        <FormWrapper
          defaultValues={{
            gallery: [{ id: '1', caption: 'Sample Photo', author: 'Charlie' }],
          }}
        >
          {({ control, register, watch }) => (
            <FieldRenderer field={arrayField} control={control} register={register} watch={watch} />
          )}
        </FormWrapper>,
      )

      // Initially open: input is present
      expect(screen.getByLabelText(/Caption/)).toBeTruthy()

      // Click row header button to collapse
      const collapseToggle = screen.getByRole('button', { name: 'Collapse Sample Photo' })
      fireEvent.click(collapseToggle)

      // Now collapsed: input is removed
      expect(screen.queryByLabelText(/Caption/)).toBeNull()

      // Click to expand again
      const expandToggle = screen.getByRole('button', { name: 'Expand Sample Photo' })
      fireEvent.click(expandToggle)
      expect(screen.getByLabelText(/Caption/)).toBeTruthy()
    })

    it('renders root-level array error and row-level subfield error', () => {
      render(
        <FormWrapper
          defaultValues={{
            gallery: [{ id: '1', caption: '', author: '' }],
          }}
        >
          {({ control, register, watch }) => (
            <FieldRenderer
              field={arrayField}
              control={control}
              register={register}
              watch={watch}
              error={{
                message: 'Must have at least 2 items',
                0: { caption: { message: 'Caption is required' } },
              }}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Must have at least 2 items')).toBeTruthy()
      expect(screen.getByText('Caption is required')).toBeTruthy()
    })

    it('renders seeded minRows rows in a create form and validates without edits (#180)', async () => {
      const arrayWithMinRows: ClientArrayField = {
        name: 'tags',
        type: 'array',
        label: 'Tags',
        required: false,
        minRows: 2,
        fields: [
          {
            name: 'name',
            type: 'text',
            label: 'Tag Name',
            required: false,
            defaultValue: 'General',
          },
        ],
      }
      const allFields = [arrayWithMinRows]
      const defaultValues = computeDefaultValues(allFields)
      const schema = clientFieldsToZod(allFields)

      let submittedData: unknown = null
      let validationErrors: unknown = null

      function CreateFormWrapper() {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        const methods = useForm<Record<string, unknown>>({
          defaultValues,
          resolver: zodResolver(schema),
        })

        return (
          <QueryClientProvider client={queryClient}>
            <PortalContainerProvider>
              <form
                onSubmit={(e) => {
                  void methods.handleSubmit(
                    (data) => {
                      submittedData = data
                    },
                    (errors) => {
                      validationErrors = errors
                    },
                  )(e)
                }}
              >
                <FieldRenderer
                  field={arrayWithMinRows}
                  control={methods.control}
                  register={methods.register}
                  watch={methods.watch}
                />
                <button type="submit">Submit Form</button>
              </form>
            </PortalContainerProvider>
          </QueryClientProvider>
        )
      }

      render(<CreateFormWrapper />)

      // Renders two rows initially without clicking Add
      const removeButtons = screen.getAllByRole('button', { name: 'Remove row' })
      expect(removeButtons).toHaveLength(2)

      // Both remove buttons are disabled because totalRows (2) <= minRows (2)
      expect((removeButtons[0] as HTMLButtonElement).disabled).toBe(true)
      expect((removeButtons[1] as HTMLButtonElement).disabled).toBe(true)

      // Submitting passes validation without edits
      fireEvent.click(screen.getByRole('button', { name: 'Submit Form' }))
      await waitFor(() => {
        expect(validationErrors).toBeNull()
        expect(submittedData).toMatchObject({
          tags: [{ name: 'General' }, { name: 'General' }],
        })
      })
    })

    it('renders relationship and upload pickers inside array rows', () => {
      const arrayWithPickers: ClientArrayField = {
        name: 'gallery',
        type: 'array',
        label: 'Gallery',
        required: false,
        fields: [
          {
            name: 'photo',
            type: 'upload',
            label: 'Photo',
            relationTo: 'media',
            required: false,
          },
          {
            name: 'author',
            type: 'relationship',
            label: 'Author',
            relationTo: 'authors',
            required: false,
          },
        ],
      }
      render(
        <FormWrapper
          defaultValues={{
            gallery: [{ id: '1', photo: null, author: null }],
          }}
        >
          {({ control, register, setValue, watch }) => (
            <FieldRenderer
              field={arrayWithPickers}
              control={control}
              register={register}
              setValue={setValue}
              watch={watch}
            />
          )}
        </FormWrapper>,
      )
      expect(screen.getByText('Photo')).toBeTruthy()
      expect(screen.getByText('Author')).toBeTruthy()
      expect(screen.getByRole('button', { name: /upload/i })).toBeTruthy()
    })
  })

  describe('BlocksFieldRenderer', () => {
    const blocksField: ClientBlocksField = {
      name: 'layout',
      type: 'blocks',
      label: 'Page Layout',
      required: false,
      blocks: [
        {
          slug: 'hero',
          labels: { singular: 'Hero', plural: 'Heroes' },
          fields: [
            { name: 'heading', type: 'text', label: 'Heading', required: true },
            { name: 'subheading', type: 'text', label: 'Subheading', required: false },
          ],
        },
        {
          slug: 'cta',
          labels: { singular: 'Call to Action', plural: 'Calls to Action' },
          fields: [
            { name: 'buttonText', type: 'text', label: 'Button Text', required: true },
            { name: 'buttonUrl', type: 'text', label: 'Button URL', required: true },
          ],
        },
      ],
    }

    it('renders empty blocks list with Add Block button', () => {
      render(
        <FormWrapper defaultValues={{ layout: [] }}>
          {({ control, register, watch }) => (
            <FieldRenderer
              field={blocksField}
              control={control}
              register={register}
              watch={watch}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Page Layout')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Add block' })).toBeTruthy()
    })

    it('adds blocks from the popover picker and updates form state', async () => {
      let submittedData: Record<string, unknown> | null = null

      render(
        <FormWrapper defaultValues={{ layout: [] }}>
          {({ control, register, watch, handleSubmit }) => (
            <div>
              <FieldRenderer
                field={blocksField}
                control={control}
                register={register}
                watch={watch}
              />
              <button
                type="button"
                onClick={() => {
                  void handleSubmit((data) => {
                    submittedData = data
                  })()
                }}
              >
                Save
              </button>
            </div>
          )}
        </FormWrapper>,
      )

      // Open popover by clicking Add block
      const addBtn = screen.getByRole('button', { name: 'Add block' })
      fireEvent.click(addBtn)

      // Both block options should be in the popover
      const heroChoice = screen.getByText('Hero')
      expect(heroChoice).toBeTruthy()
      expect(screen.getByText('Call to Action')).toBeTruthy()

      // Choose Hero block
      fireEvent.click(heroChoice)

      // Heading input should appear
      await waitFor(() => {
        expect(screen.getByLabelText(/Heading/)).toBeTruthy()
      })

      fireEvent.change(screen.getByLabelText(/Heading/), {
        target: { value: 'Welcome to our site' },
      })

      // Add a CTA block
      fireEvent.click(screen.getByRole('button', { name: 'Add block' }))
      const ctaChoice = screen.getByText('Call to Action')
      fireEvent.click(ctaChoice)

      await waitFor(() => {
        expect(screen.getByLabelText(/Button Text/)).toBeTruthy()
      })

      fireEvent.change(screen.getByLabelText(/Button Text/), {
        target: { value: 'Click Here' },
      })
      fireEvent.change(screen.getByLabelText(/Button URL/), {
        target: { value: 'https://example.com' },
      })

      // Submit and verify blockType and field values
      fireEvent.click(screen.getByText('Save'))

      await waitFor(() => {
        expect(submittedData).toMatchObject({
          layout: [
            {
              blockType: 'hero',
              heading: 'Welcome to our site',
            },
            {
              blockType: 'cta',
              buttonText: 'Click Here',
              buttonUrl: 'https://example.com',
            },
          ],
        })
      })
    })

    it('supports reordering, duplicating, and removing blocks', async () => {
      let submittedData: Record<string, unknown> | null = null

      render(
        <FormWrapper
          defaultValues={{
            layout: [
              { id: '1', blockType: 'hero', heading: 'First Hero' },
              { id: '2', blockType: 'cta', buttonText: 'First CTA', buttonUrl: '/cta' },
            ],
          }}
        >
          {({ control, register, watch, handleSubmit }) => (
            <div>
              <FieldRenderer
                field={blocksField}
                control={control}
                register={register}
                watch={watch}
              />
              <button
                type="button"
                onClick={() => {
                  void handleSubmit((data) => {
                    submittedData = data
                  })()
                }}
              >
                Save
              </button>
            </div>
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Hero - First Hero')).toBeTruthy()
      expect(screen.getByText('Call to Action - First CTA')).toBeTruthy()

      // Move CTA up
      const moveUpButtons = screen.getAllByRole('button', { name: 'Move block up' })
      expect((moveUpButtons[0] as HTMLButtonElement).disabled).toBe(true)
      expect((moveUpButtons[1] as HTMLButtonElement).disabled).toBe(false)

      fireEvent.click(moveUpButtons[1]!)

      // Save and verify order swapped
      fireEvent.click(screen.getByText('Save'))
      await waitFor(() => {
        expect(submittedData).toMatchObject({
          layout: [
            { blockType: 'cta', buttonText: 'First CTA' },
            { blockType: 'hero', heading: 'First Hero' },
          ],
        })
      })

      // Duplicate the first block
      const duplicateButtons = screen.getAllByRole('button', { name: 'Duplicate block' })
      fireEvent.click(duplicateButtons[0]!)

      await waitFor(() => {
        const removeButtons = screen.getAllByRole('button', { name: 'Remove block' })
        expect(removeButtons).toHaveLength(3)
      })

      // Remove the last block
      const removeButtons = screen.getAllByRole('button', { name: 'Remove block' })
      fireEvent.click(removeButtons[2]!)

      await waitFor(() => {
        const currentRemoveButtons = screen.getAllByRole('button', { name: 'Remove block' })
        expect(currentRemoveButtons).toHaveLength(2)
      })
    })

    it('toggles collapse on block row header click', () => {
      render(
        <FormWrapper
          defaultValues={{
            layout: [{ id: '1', blockType: 'hero', heading: 'Hero Content' }],
          }}
        >
          {({ control, register, watch }) => (
            <FieldRenderer
              field={blocksField}
              control={control}
              register={register}
              watch={watch}
            />
          )}
        </FormWrapper>,
      )

      // Initially open
      expect(screen.getByLabelText(/Heading/)).toBeTruthy()

      // Click to collapse
      const collapseToggle = screen.getByRole('button', { name: 'Collapse Hero - Hero Content' })
      fireEvent.click(collapseToggle)

      // Input hidden
      expect(screen.queryByLabelText(/Heading/)).toBeNull()

      // Click to expand
      const expandToggle = screen.getByRole('button', { name: 'Expand Hero - Hero Content' })
      fireEvent.click(expandToggle)
      expect(screen.getByLabelText(/Heading/)).toBeTruthy()
    })

    it('renders root-level blocks error and block-level subfield error', () => {
      render(
        <FormWrapper
          defaultValues={{
            layout: [{ id: '1', blockType: 'hero', heading: '' }],
          }}
        >
          {({ control, register, watch }) => (
            <FieldRenderer
              field={blocksField}
              control={control}
              register={register}
              watch={watch}
              error={{
                message: 'Must have at least 2 blocks',
                0: { heading: { message: 'Heading is required' } },
              }}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Must have at least 2 blocks')).toBeTruthy()
      expect(screen.getByText('Heading is required')).toBeTruthy()
    })

    it('renders relationship and upload pickers inside block rows', () => {
      const blocksWithPickers: ClientBlocksField = {
        name: 'layout',
        type: 'blocks',
        label: 'Layout',
        required: false,
        blocks: [
          {
            slug: 'hero',
            labels: { singular: 'Hero', plural: 'Heroes' },
            fields: [
              {
                name: 'bgImage',
                type: 'upload',
                label: 'Background Image',
                relationTo: 'media',
                required: false,
              },
              {
                name: 'featuredAuthor',
                type: 'relationship',
                label: 'Featured Author',
                relationTo: 'authors',
                required: false,
              },
            ],
          },
        ],
      }
      render(
        <FormWrapper
          defaultValues={{
            layout: [
              {
                id: '1',
                blockType: 'hero',
                bgImage: null,
                featuredAuthor: null,
              },
            ],
          }}
        >
          {({ control, register, setValue, watch }) => (
            <FieldRenderer
              field={blocksWithPickers}
              control={control}
              register={register}
              setValue={setValue}
              watch={watch}
            />
          )}
        </FormWrapper>,
      )
      expect(screen.getByText('Background Image')).toBeTruthy()
      expect(screen.getByText('Featured Author')).toBeTruthy()
      expect(screen.getByRole('button', { name: /upload/i })).toBeTruthy()
    })
  })

  describe('conditional fields via admin.condition', () => {
    it('mounts and unmounts reactively when sibling field value changes', () => {
      const formatField: ClientSelectField = {
        name: 'format',
        type: 'select',
        label: 'Format',
        required: true,
        options: [
          { label: 'Standard', value: 'standard' },
          { label: 'Video', value: 'video' },
        ],
      }

      const videoUrlField: ClientTextField = {
        name: 'videoUrl',
        type: 'text',
        label: 'Video URL',
        required: true,
        condition: { format: { equals: 'video' } },
      }

      render(
        <FormWrapper defaultValues={{ format: 'standard' }}>
          {({ control, register, setValue, watch }) => (
            <>
              <button
                type="button"
                data-testid="set-video"
                onClick={() => setValue('format', 'video')}
              >
                Set Video
              </button>
              <button
                type="button"
                data-testid="set-standard"
                onClick={() => setValue('format', 'standard')}
              >
                Set Standard
              </button>
              <FieldRenderer
                field={formatField}
                control={control}
                register={register}
                setValue={setValue}
                watch={watch}
              />
              <FieldRenderer
                field={videoUrlField}
                control={control}
                register={register}
                setValue={setValue}
                watch={watch}
              />
            </>
          )}
        </FormWrapper>,
      )

      // Initially format is 'standard', so Video URL is hidden
      expect(screen.queryByLabelText(/video url/i)).toBeNull()

      // Change format to 'video'
      act(() => {
        fireEvent.click(screen.getByTestId('set-video'))
      })

      // Video URL should now be rendered
      expect(screen.getByLabelText(/video url/i)).toBeTruthy()

      // Change format back to 'standard'
      act(() => {
        fireEvent.click(screen.getByTestId('set-standard'))
      })

      // Video URL should be unmounted
      expect(screen.queryByLabelText(/video url/i)).toBeNull()
    })

    it('mounts and unmounts conditional fields inside array rows based on row data', () => {
      const galleryField: ClientArrayField = {
        name: 'gallery',
        type: 'array',
        label: 'Gallery',
        required: false,
        fields: [
          {
            name: 'mediaType',
            type: 'select',
            label: 'Media Type',
            required: true,
            options: [
              { label: 'Image', value: 'image' },
              { label: 'Video', value: 'video' },
            ],
          },
          {
            name: 'videoEmbed',
            type: 'text',
            label: 'Video Embed',
            required: false,
            condition: { mediaType: { equals: 'video' } },
          },
        ],
      }

      render(
        <FormWrapper
          defaultValues={{
            gallery: [
              { id: '1', mediaType: 'image' },
              { id: '2', mediaType: 'video' },
            ],
          }}
        >
          {({ control, register, setValue, watch }) => (
            <>
              <button
                type="button"
                data-testid="toggle-row-0"
                onClick={() => setValue('gallery.0.mediaType' as never, 'video' as never)}
              >
                Toggle Row 0
              </button>
              <FieldRenderer
                field={galleryField}
                control={control}
                register={register}
                setValue={setValue}
                watch={watch}
              />
            </>
          )}
        </FormWrapper>,
      )

      // Only Row 1 has mediaType: video, so only one Video Embed input exists initially
      const embedsBefore = screen.getAllByLabelText(/video embed/i)
      expect(embedsBefore).toHaveLength(1)

      // Toggle row 0 to 'video'
      act(() => {
        fireEvent.click(screen.getByTestId('toggle-row-0'))
      })

      // Now both rows have mediaType: video, so two Video Embed inputs exist
      const embedsAfter = screen.getAllByLabelText(/video embed/i)
      expect(embedsAfter).toHaveLength(2)
    })

    it('mounts and unmounts block row conditional fields conditioned on $root', () => {
      const showBannerField: ClientCheckboxField = {
        name: 'showBanner',
        type: 'checkbox',
        label: 'Show Banner',
        required: false,
      }

      const layoutField: ClientBlocksField = {
        name: 'layout',
        type: 'blocks',
        label: 'Layout',
        required: false,
        blocks: [
          {
            slug: 'hero',
            labels: { singular: 'Hero', plural: 'Heroes' },
            fields: [
              {
                name: 'bannerText',
                type: 'text',
                label: 'Banner Text',
                required: false,
                condition: { '$root.showBanner': { equals: true } },
              },
            ],
          },
        ],
      }

      render(
        <FormWrapper
          defaultValues={{
            showBanner: false,
            layout: [{ id: '1', blockType: 'hero' }],
          }}
        >
          {({ control, register, setValue, watch }) => (
            <>
              <button
                type="button"
                data-testid="enable-banner"
                onClick={() => setValue('showBanner', true)}
              >
                Enable Banner
              </button>
              <FieldRenderer
                field={showBannerField}
                control={control}
                register={register}
                setValue={setValue}
                watch={watch}
              />
              <FieldRenderer
                field={layoutField}
                control={control}
                register={register}
                setValue={setValue}
                watch={watch}
              />
            </>
          )}
        </FormWrapper>,
      )

      // Initially showBanner is false, so bannerText is not rendered
      expect(screen.queryByLabelText(/banner text/i)).toBeNull()

      // Enable banner
      act(() => {
        fireEvent.click(screen.getByTestId('enable-banner'))
      })

      // Banner Text should now be rendered
      expect(screen.getByLabelText(/banner text/i)).toBeTruthy()
    })

    it('does not re-render conditional fields when typing in unrelated inputs (#177)', () => {
      const titleField: ClientTextField = {
        name: 'title',
        type: 'text',
        label: 'Title',
        required: true,
      }

      const formatField: ClientSelectField = {
        name: 'format',
        type: 'select',
        label: 'Format',
        required: true,
        options: [
          { label: 'Standard', value: 'standard' },
          { label: 'Video', value: 'video' },
        ],
      }

      const videoUrlField: ClientTextField = {
        name: 'videoUrl',
        type: 'text',
        label: 'Video URL',
        required: false,
        condition: { format: { equals: 'video' } },
      }

      const showBioField: ClientCheckboxField = {
        name: 'showBio',
        type: 'checkbox',
        label: 'Show Bio',
        required: false,
      }

      const bioField: ClientTextareaField = {
        name: 'bio',
        type: 'textarea',
        label: 'Bio',
        required: false,
        condition: { '$root.showBio': { equals: true } },
      }

      const onVideoUrlRender = vi.fn()
      const onBioRender = vi.fn()
      let formSetValue: UseFormSetValue<Record<string, unknown>> | undefined

      render(
        <FormWrapper defaultValues={{ title: '', format: 'standard', showBio: false }}>
          {({ control, register, setValue, watch }) => {
            formSetValue = setValue
            return (
              <>
                <FieldRenderer
                  field={titleField}
                  control={control}
                  register={register}
                  setValue={setValue}
                  watch={watch}
                />
                <FieldRenderer
                  field={formatField}
                  control={control}
                  register={register}
                  setValue={setValue}
                  watch={watch}
                />
                <FieldRenderer
                  field={showBioField}
                  control={control}
                  register={register}
                  setValue={setValue}
                  watch={watch}
                />
                <Profiler id="videoUrl" onRender={onVideoUrlRender}>
                  <FieldRenderer
                    field={videoUrlField}
                    control={control}
                    register={register}
                    setValue={setValue}
                    watch={watch}
                  />
                </Profiler>
                <Profiler id="bio" onRender={onBioRender}>
                  <FieldRenderer
                    field={bioField}
                    control={control}
                    register={register}
                    setValue={setValue}
                    watch={watch}
                  />
                </Profiler>
              </>
            )
          }}
        </FormWrapper>,
      )

      // Both conditional fields have finished mounting
      const initialVideoCalls = onVideoUrlRender.mock.calls.length
      const initialBioCalls = onBioRender.mock.calls.length
      expect(initialVideoCalls).toBeGreaterThanOrEqual(1)
      expect(initialBioCalls).toBeGreaterThanOrEqual(1)

      // Type into the unrelated "title" input
      const titleInput = screen.getByLabelText(/title/i)
      act(() => {
        fireEvent.change(titleInput, { target: { value: 'My New Post' } })
      })

      // Neither conditional field should have re-rendered!
      expect(onVideoUrlRender).toHaveBeenCalledTimes(initialVideoCalls)
      expect(onBioRender).toHaveBeenCalledTimes(initialBioCalls)

      // Now change the format field that videoUrl watches
      act(() => {
        formSetValue?.('format', 'video')
      })

      // videoUrl re-renders because its watched field changed
      expect(onVideoUrlRender.mock.calls.length).toBeGreaterThan(initialVideoCalls)
      // bio still has NOT re-rendered because showBio did not change
      expect(onBioRender).toHaveBeenCalledTimes(initialBioCalls)

      // Now toggle showBio checkbox that bio watches
      const currentVideoCalls = onVideoUrlRender.mock.calls.length
      act(() => {
        formSetValue?.('showBio', true)
      })

      // bio re-renders because showBio changed
      expect(onBioRender.mock.calls.length).toBeGreaterThan(initialBioCalls)
      // videoUrl did NOT re-render because format did not change
      expect(onVideoUrlRender).toHaveBeenCalledTimes(currentVideoCalls)
    })
  })

  describe('theme styling classes (#183)', () => {
    it('applies theme utilities to group, array, and blocks without undefined CSS variables', () => {
      const groupField = {
        name: 'seo',
        type: 'group' as const,
        label: 'SEO',
        required: true,
        fields: [{ name: 'title', type: 'text' as const, label: 'Title', required: true }],
      }
      const arrayField: ClientArrayField = {
        name: 'items',
        type: 'array',
        label: 'Items',
        required: false,
        fields: [{ name: 'text', type: 'text', label: 'Text', required: true }],
      }
      const blocksField: ClientBlocksField = {
        name: 'layout',
        type: 'blocks',
        label: 'Layout',
        required: false,
        blocks: [
          {
            slug: 'hero',
            labels: { singular: 'Hero', plural: 'Heroes' },
            fields: [{ name: 'heading', type: 'text', label: 'Heading', required: true }],
          },
        ],
      }

      const { container } = render(
        <FormWrapper
          defaultValues={{
            seo: { title: 'Test' },
            items: [{ id: '1', text: 'Item 1' }],
            layout: [{ id: '2', blockType: 'hero', heading: 'Hero 1' }],
          }}
        >
          {({ control, register, watch }) => (
            <>
              <FieldRenderer field={groupField} control={control} register={register} />
              <FieldRenderer
                field={arrayField}
                control={control}
                register={register}
                watch={watch}
              />
              <FieldRenderer
                field={blocksField}
                control={control}
                register={register}
                watch={watch}
              />
            </>
          )}
        </FormWrapper>,
      )

      // Group fieldset uses lt:border-border, legend uses lt:text-foreground
      const groupFieldset = container.querySelector('[data-group="seo"]')
      expect(groupFieldset?.className).toContain('lt:border-border')
      expect(groupFieldset?.className).not.toContain('lt:border-[var(--lontar-border)]')

      // Array row uses lt:border-border, lt:bg-card, and header strip uses lt:bg-muted/50
      const arrayRow = container.querySelector('[data-array-row="0"]')
      expect(arrayRow?.className).toContain('lt:border-border')
      expect(arrayRow?.className).toContain('lt:bg-card')
      expect(arrayRow?.className).not.toContain('lt:bg-[var(--lontar-card)]')

      // Block row uses lt:border-border, lt:bg-card
      const blockRow = container.querySelector('[data-block-row="0"]')
      expect(blockRow?.className).toContain('lt:border-border')
      expect(blockRow?.className).toContain('lt:bg-card')
      expect(blockRow?.className).not.toContain('lt:bg-[var(--lontar-card)]')
    })
  })

  describe('Field permissions and locking (#341)', () => {
    it('omits field when permissions.read is false', () => {
      const field: ClientTextField = {
        name: 'secretKey',
        type: 'text',
        label: 'Secret Key',
        required: false,
      }

      const { container } = render(
        <FormWrapper>
          {({ control, register }) => (
            <FieldRenderer
              field={field}
              control={control}
              register={register}
              permissions={{ read: false, create: false, update: false }}
            />
          )}
        </FormWrapper>,
      )

      expect(container.querySelector('input[name="secretKey"]')).toBeNull()
      expect(screen.queryByText('Secret Key')).toBeNull()
    })

    it('renders disabled input with padlock indicator when permissions.update is false in edit mode', () => {
      const field: ClientTextField = {
        name: 'username',
        type: 'text',
        label: 'Username',
        required: true,
      }

      render(
        <FormWrapper defaultValues={{ username: 'alice' }}>
          {({ control, register }) => (
            <FieldRenderer
              field={field}
              control={control}
              register={register}
              mode="edit"
              permissions={{ read: true, create: true, update: false }}
            />
          )}
        </FormWrapper>,
      )

      const input = screen.getByRole<HTMLInputElement>('textbox')
      expect(input.disabled).toBe(true)
      expect(screen.getByTestId('locked-icon-username')).toBeTruthy()
    })

    it('renders disabled input with padlock indicator when permissions.create is false in create mode', () => {
      const field: ClientTextField = {
        name: 'managedField',
        type: 'text',
        label: 'Managed Field',
        required: false,
      }

      render(
        <FormWrapper>
          {({ control, register }) => (
            <FieldRenderer
              field={field}
              control={control}
              register={register}
              mode="create"
              permissions={{ read: true, create: false, update: true }}
            />
          )}
        </FormWrapper>,
      )

      const input = screen.getByRole<HTMLInputElement>('textbox')
      expect(input.disabled).toBe(true)
      expect(screen.getByTestId('locked-icon-managedField')).toBeTruthy()
    })

    it('renders disabled input with padlock when readOnlyDoc is true', () => {
      const field: ClientTextField = {
        name: 'title',
        type: 'text',
        label: 'Title',
        required: true,
      }

      render(
        <FormWrapper defaultValues={{ title: 'Post 1' }}>
          {({ control, register }) => (
            <FieldRenderer
              field={field}
              control={control}
              register={register}
              mode="edit"
              readOnlyDoc={true}
              permissions={{ read: true, create: true, update: true }}
            />
          )}
        </FormWrapper>,
      )

      const input = screen.getByRole<HTMLInputElement>('textbox')
      expect(input.disabled).toBe(true)
      expect(screen.getByTestId('locked-icon-title')).toBeTruthy()
    })

    it('handles nested group field permissions', () => {
      const groupField: ClientGroupField = {
        name: 'meta',
        type: 'group',
        label: 'Metadata',
        required: false,
        fields: [
          { name: 'publicNote', type: 'text', label: 'Public Note', required: false },
          { name: 'secretInternal', type: 'text', label: 'Secret Internal', required: false },
          { name: 'readOnlyCode', type: 'text', label: 'Read-only Code', required: false },
        ],
      }

      const permissions: FieldPermission = {
        read: true,
        create: true,
        update: true,
        fields: {
          publicNote: { read: true, create: true, update: true },
          secretInternal: { read: false, create: false, update: false },
          readOnlyCode: { read: true, create: false, update: false },
        },
      }

      render(
        <FormWrapper defaultValues={{ meta: { publicNote: 'hello', readOnlyCode: 'ABC' } }}>
          {({ control, register }) => (
            <FieldRenderer
              field={groupField}
              control={control}
              register={register}
              mode="edit"
              permissions={permissions}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByText('Metadata')).toBeTruthy()
      expect(screen.getByText('Public Note')).toBeTruthy()
      expect(screen.queryByText('Secret Internal')).toBeNull()
      expect(screen.getByText('Read-only Code')).toBeTruthy()
      expect(screen.getByTestId('locked-icon-meta.readOnlyCode')).toBeTruthy()
    })

    it('renders padlock icon when group field itself is locked (#383)', () => {
      const groupField: ClientGroupField = {
        name: 'meta',
        type: 'group',
        label: 'Metadata',
        required: false,
        fields: [{ name: 'note', type: 'text', label: 'Note', required: false }],
      }

      const permissions: FieldPermission = {
        read: true,
        create: true,
        update: false,
      }

      render(
        <FormWrapper defaultValues={{ meta: { note: 'value' } }}>
          {({ control, register }) => (
            <FieldRenderer
              field={groupField}
              control={control}
              register={register}
              mode="edit"
              permissions={permissions}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByTestId('locked-icon-meta')).toBeTruthy()
    })

    it('handles array field permissions: disables adding/editing when array is locked, filters subfields', () => {
      const arrayField: ClientArrayField = {
        name: 'items',
        type: 'array',
        label: 'Items',
        required: false,
        fields: [
          { name: 'name', type: 'text', label: 'Name', required: false },
          { name: 'hiddenId', type: 'text', label: 'Hidden ID', required: false },
        ],
      }

      const permissions: FieldPermission = {
        read: true,
        create: false,
        update: false,
        fields: {
          name: { read: true, create: false, update: false },
          hiddenId: { read: false, create: false, update: false },
        },
      }

      render(
        <FormWrapper defaultValues={{ items: [{ id: '1', name: 'First', hiddenId: 'X' }] }}>
          {({ control, register, watch }) => (
            <FieldRenderer
              field={arrayField}
              control={control}
              register={register}
              watch={watch}
              mode="edit"
              permissions={permissions}
            />
          )}
        </FormWrapper>,
      )

      // Add Row button should be disabled
      const addBtn = screen.getByRole('button', { name: /Add Item/i })
      expect((addBtn as HTMLButtonElement).disabled).toBe(true)

      // Lock icon on array header
      expect(screen.getByTestId('locked-icon-items')).toBeTruthy()

      // Subfield hiddenId should not be rendered
      expect(screen.queryByText('Hidden ID')).toBeNull()
      expect(screen.getByText('Name')).toBeTruthy()
    })

    it('omits unreadable conditional field even if condition is satisfied', () => {
      const conditionField: ClientTextField = {
        name: 'conditionalSecret',
        type: 'text',
        label: 'Conditional Secret',
        required: false,
        condition: { field: 'showSecret', equals: true },
      }

      render(
        <FormWrapper defaultValues={{ showSecret: true }}>
          {({ control, register, watch }) => (
            <FieldRenderer
              field={conditionField}
              control={control}
              register={register}
              watch={watch}
              permissions={{ read: false, create: false, update: false }}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.queryByText('Conditional Secret')).toBeNull()
    })
  })

  describe('localization markers and fallback placeholders (#428)', () => {
    const localizedTitle: ClientTextField = {
      name: 'title',
      type: 'text',
      label: 'Title',
      required: true,
      localized: true,
    }

    const sharedSlug: ClientTextField = {
      name: 'slug',
      type: 'text',
      label: 'Slug',
      required: true,
      localized: false,
    }

    it('renders localized badge for localized field and shared badge for shared field when hasLocalization is true', () => {
      render(
        <FormWrapper defaultValues={{}}>
          {({ control, register }) => (
            <div>
              <FieldRenderer
                field={localizedTitle}
                control={control}
                register={register}
                hasLocalization={true}
              />
              <FieldRenderer
                field={sharedSlug}
                control={control}
                register={register}
                hasLocalization={true}
              />
            </div>
          )}
        </FormWrapper>,
      )

      expect(screen.getByTestId('field-localized-title').textContent).toContain('Localized')
      expect(screen.getByTestId('field-shared-slug').textContent).toContain('Shared')
    })

    it('omits localization badges when hasLocalization is false or not provided', () => {
      render(
        <FormWrapper defaultValues={{}}>
          {({ control, register }) => (
            <div>
              <FieldRenderer
                field={localizedTitle}
                control={control}
                register={register}
                hasLocalization={false}
              />
            </div>
          )}
        </FormWrapper>,
      )

      expect(screen.queryByTestId('field-localized-title')).toBeNull()
      expect(screen.queryByTestId('field-shared-title')).toBeNull()
    })

    it('displays fallbackValue as input placeholder when field is empty', () => {
      render(
        <FormWrapper defaultValues={{ title: '' }}>
          {({ control, register }) => (
            <FieldRenderer
              field={localizedTitle}
              control={control}
              register={register}
              hasLocalization={true}
              fallbackValue="English Fallback Title"
            />
          )}
        </FormWrapper>,
      )

      const input = screen.getByRole('textbox', { name: /Title/i })
      expect(input.getAttribute('placeholder')).toBe('English Fallback Title')
    })

    it('renders localization badge on checkbox field', () => {
      const localizedCheckbox: ClientCheckboxField = {
        name: 'featured',
        type: 'checkbox',
        label: 'Featured',
        required: false,
        localized: true,
      }

      render(
        <FormWrapper defaultValues={{}}>
          {({ control, register }) => (
            <FieldRenderer
              field={localizedCheckbox}
              control={control}
              register={register}
              hasLocalization={true}
            />
          )}
        </FormWrapper>,
      )

      expect(screen.getByTestId('field-localized-featured').textContent).toContain('Localized')
    })
  })
})
