/**
 * English sentences for Fit Courses: why a skin could not be covered
 * with courses of developable pieces.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * Fit Courses' English entries for its fit.
 * @internal
 */
export const COURSES_EN = {
    'course-fit.in-course': {
        message: '{$reason} (Course {$course :integer}.)',
        note: 'Adds the number of the course that did not fit to a sentence above. reason: that sentence, already written. course: counted from 1.',
        params: { reason: 'text', course: 'number' },
    },
    'course-fit.bound-exceeded': {
        message: 'The course stands {$deviation :distance} off the skin at its narrowest width; the bound is {$bound :distance}.',
        params: { deviation: 'distance', bound: 'distance' },
    },
    'course-fit.bound-exceeded#not-positive': { message: 'The deviation bound must be more than 0.' },
    'course-fit.not-a-surface#flat': { message: 'A face of the skin is flat, with no curved surface to read.', detail: 'Select curved faces.' },
    'course-fit.not-a-surface#empty': { message: 'No faces are selected.' },
    'course-fit.not-a-surface#unreadable': { message: 'A face of the skin cannot be read.' },
    'course-fit.no-section#turns': {
        message: 'The section turns too fast here to fit within {$tolerance :distance}.',
        params: { tolerance: 'distance' },
    },
    'course-fit.no-section': { message: 'No section plane meets the skin.' },
    'course-fit.no-section#miss': { message: 'The section planes miss the skin.', detail: 'Check the course direction.' },
    'course-fit.no-section#unreadable': { message: 'The section plane cannot be read on a face of the skin.' },
    'course-fit.no-section#point': { message: 'The section is a point.' },
    'course-fit.no-section#too-many-pieces': { message: 'The section needs too many pieces to fit: the skin may be folded here.' },
    'course-fit.lap-clash': {
        message: 'The skin is convex across the courses in one place and concave in another.',
        detail: 'Select the two parts separately.',
    },
    'course-fit.too-curved': {
        message: '.input {$why :string} .match $why saddle {{Within {$bound :distance}, a course can be only {$width :distance} wide here: the section runs close to a direction in which the skin does not bend (the straight row of a saddle), so no course touches it there. Try another course direction.}} * {{Within {$bound :distance}, a course can be only {$width :distance} wide here: the skin bends too sharply across the course.}}',
        detail: '.input {$short :string} .match $short minimum {{That is under the {$limit :distance} minimum width.}} * {{That is too narrow to lap by {$limit :distance}.}}',
        note: 'why: saddle (the section follows a straight row of the skin) or bend. short: what the width falls short of, minimum or lap. bound: the deviation bound. width: the widest course here. limit: the minimum width, or the lap.',
        params: { why: 'text', short: 'text', bound: 'distance', width: 'distance', limit: 'distance' },
    },
    'course-fit.singular': { message: "The skin's parametrization is singular here." },
    'course-fit.singular#perpendicular': { message: 'Neighboring rulings here are at right angles to a common plane.' },
    'course-fit.along-section': { message: "The skin's rulings here lie in the section plane." },
    'course-fit.along-section#edge': { message: "The course's ruling runs along its edge." },
    'course-fit.too-many-pieces': { message: 'The skin turns too fast here for a course of pieces.' },
    'course-fit.too-many-pieces#crease': { message: "The skin's rulings turn abruptly here (a crease in the skin)." },
    'course-fit.edge-of-regression': {
        message: "The course's rulings meet within its width: the skin twists too fast across it for this width.",
    },
    'course-fit.edge-of-regression#closes': { message: "The course's width closes to nothing here." },
} as const satisfies MessageCatalog;
